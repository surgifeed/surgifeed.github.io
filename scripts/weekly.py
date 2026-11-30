#!/usr/bin/env python3
"""Weekly "Top 5 papers" per specialty, as data (for the site and slides) and a PDF (for study or journal club).
Runs in the daily Action but only builds a specialty's week once (first run of each ISO week). Use --force to rebuild.
Selection rule (fixed, no AI, no guessing):
  1. Candidates: papers of the specialty published in the last 30 days that have an abstract, not retracted, not an editorial/letter/comment.
  2. Rank by evidence design from PubMed publication types (meta-analysis, systematic review, RCT, guideline, trial, observational, ...),
     then open-access first (full text can be read), then newest.
  3. Papers featured the week before are skipped when there are enough others.
Text in the PDF is the abstract's own words (conclusion sentences), never rewritten."""
import argparse, datetime, glob, json, os, re, shutil, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, "site", "data"); W = os.path.join(D, "weekly")
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans"

def sentences(t):
    raw = re.findall(r"[^.!?]+(?:\([^)]*\))?[^.!?]*[.!?]+(?:\s|$)|[^.!?]+$", re.sub(r"\s+", " ", t or "")) or []
    out = []
    for s in raw:                                  # glue tiny fragments (e.g. "29].") onto the sentence before
        if out and len(s.strip()) < 25: out[-1] += s
        else: out.append(s)
    return out

def key_points(a):
    parts = a.get("abstract") or []
    def sec(*names):
        return " ".join(p["text"] for p in parts if any(n in (p.get("label") or "").lower() for n in names))
    res, con = sec("result", "finding"), sec("conclu", "interpretation", "implication")
    if not con and parts and not any(p.get("label") for p in parts):
        ss = sentences(" ".join(p["text"] for p in parts)); con = " ".join(ss[-2:]); res = ""
    clip = lambda t, n: " ".join(s.strip() for s in sentences(t)[:n]).strip()
    return {"results": clip(res, 2), "conclusion": clip(con, 2)}

def questions(st):
    if st == "RCT": return ["Was allocation random and concealed?", "Was the primary outcome clinically relevant, and was follow-up complete?", "Does the trial population match your patients?"]
    if st in ("Meta-analysis", "Systematic review") or "review" in st.lower(): return ["Was the search comprehensive and reproducible?", "How heterogeneous were the included studies?", "Is the pooled result applicable to your practice?"]
    if st == "Guideline" or st == "Consensus statement": return ["Who wrote it and how was the evidence graded?", "Which recommendations are strong and which are weak?", "What would change in your unit's practice?"]
    return ["Is the sample representative, and how were patients selected?", "What confounders could explain the result?", "Would this change what you do on Monday?"]

def iso(d): y, w, _ = d.isocalendar(); return f"{y}-W{w:02d}"

def select(sp, search, arts, today, prev_pmids):
    cut = (today - datetime.timedelta(days=30)).isoformat(); hi = (today + datetime.timedelta(days=35)).isoformat()
    c = []
    for e in search:
        if sp not in e["s"] or not (cut <= e["d"] <= hi): continue
        a = arts.get(e["p"])
        if not a or a.get("retracted") or not a.get("abstract") or e.get("er", 99) >= 10: continue
        c.append((e.get("er", 99), 0 if e.get("oa") else 1, "".join(chr(255 - ord(ch)) for ch in e["d"]), e["p"], e, a))
    c.sort(key=lambda x: x[:4])
    fresh = [x for x in c if x[3] not in prev_pmids]
    pick = (fresh + [x for x in c if x[3] in prev_pmids])[:5] if len(fresh) < 5 else fresh[:5]
    return [(x[4], x[5]) for x in pick], len(c)

def paper_json(e, a):
    kp = key_points(a)
    return {"pmid": a["pmid"], "key": e["k"], "title": a["title"], "authors": (a.get("authors") or [])[:6], "journal": a.get("journal_abbr") or a.get("journal"),
            "date": a["date"], "study_type": a["study_type"], "ev": a.get("ev", "u"), "oa": bool(a.get("oa")), "doi": a.get("doi", ""),
            "results": kp["results"], "conclusion": kp["conclusion"], "questions": questions(a["study_type"])[:3],
            "url": "https://pubmed.ncbi.nlm.nih.gov/%s/" % a["pmid"]}

def make_pdf(path, spec_name, week, rng, papers, site_url):
    from fpdf import FPDF
    pdf = FPDF(format="A4"); pdf.set_auto_page_break(True, 16); pdf.set_margins(16, 16, 16)
    uni = os.path.exists(FONT + ".ttf")
    if uni: pdf.add_font("F", "", FONT + ".ttf"); pdf.add_font("F", "B", FONT + "-Bold.ttf"); fam = "F"
    else: fam = "Helvetica"
    cl = (lambda s: s) if uni else (lambda s: (s or "").encode("latin-1", "replace").decode("latin-1"))
    pdf.add_page()
    pdf.set_fill_color(20, 39, 74); pdf.rect(0, 0, 210, 34, "F")
    pdf.set_text_color(255, 255, 255); pdf.set_font(fam, "B", 19); pdf.set_xy(16, 9); pdf.cell(0, 9, cl("SurgiFeed UK · Weekly top 5"))
    pdf.set_font(fam, "", 11); pdf.set_xy(16, 20); pdf.cell(0, 6, cl(f"{spec_name} · Week {week[-2:]} ({rng})"))
    pdf.set_text_color(27, 36, 51); pdf.set_xy(16, 40); pdf.set_font(fam, "", 9)
    pdf.multi_cell(0, 4.6, cl("For study and journal club. Papers published in the last 30 days, ranked by study design (from PubMed publication types), then open access, then newest. Text below is quoted from the abstracts. Check the original paper before changing practice."), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(3)
    for i, p in enumerate(papers, 1):
        if pdf.get_y() > 235: pdf.add_page()
        pdf.set_font(fam, "B", 12.5); pdf.set_text_color(20, 39, 74); pdf.multi_cell(0, 6, cl(f"{i}. {p['title']}"), new_x="LMARGIN", new_y="NEXT")
        pdf.set_font(fam, "", 8.5); pdf.set_text_color(95, 107, 125)
        au = ", ".join(p["authors"][:3]) + (" et al." if len(p["authors"]) > 3 else "")
        pdf.multi_cell(0, 4.4, cl(f"{au} · {p['journal']} · {p['date']} · {'Open access' if p['oa'] else 'Abstract only (subscription)'}"), new_x="LMARGIN", new_y="NEXT")
        pdf.set_font(fam, "B", 9); pdf.set_text_color(42, 127, 142)
        pdf.cell(0, 5, cl(("★ " if p["ev"] == "s" else "") + ("Evidence: " + p["study_type"] if p["ev"] != "u" else "Evidence: study type not stated by PubMed")), new_x="LMARGIN", new_y="NEXT")
        pdf.set_text_color(27, 36, 51); pdf.set_font(fam, "", 9.5)
        if p["results"]: pdf.multi_cell(0, 4.8, cl("Results (abstract): " + p["results"]), new_x="LMARGIN", new_y="NEXT")
        if p["conclusion"]: pdf.multi_cell(0, 4.8, cl("Conclusion (abstract): " + p["conclusion"]), new_x="LMARGIN", new_y="NEXT")
        pdf.set_font(fam, "B", 9); pdf.cell(0, 5, cl("Journal club questions"), new_x="LMARGIN", new_y="NEXT"); pdf.set_font(fam, "", 9)
        for q in p["questions"]: pdf.multi_cell(0, 4.6, cl("• " + q), new_x="LMARGIN", new_y="NEXT")
        pdf.set_font(fam, "", 8.5); pdf.set_text_color(42, 127, 142)
        pdf.cell(0, 5, cl(p["url"]), link=p["url"], new_x="LMARGIN", new_y="NEXT")
        pdf.set_draw_color(220, 216, 207); pdf.line(16, pdf.get_y() + 2, 194, pdf.get_y() + 2); pdf.ln(5)
    pdf.set_font(fam, "", 8); pdf.set_text_color(95, 107, 125)
    pdf.multi_cell(0, 4, cl(f"Source: PubMed. Educational use, not medical advice. More at {site_url}"), new_x="LMARGIN", new_y="NEXT")
    pdf.output(path)

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--force", action="store_true"); ap.add_argument("--today"); ap.add_argument("--site-url", default="https://surgifeed.github.io/")
    a = ap.parse_args()
    today = datetime.date.fromisoformat(a.today) if a.today else datetime.datetime.utcnow().date()
    week = iso(today); mon = today - datetime.timedelta(days=today.weekday()); sun = mon + datetime.timedelta(days=6)
    rng = f"{mon.day} {mon:%b} to {sun.day} {sun:%b %Y}"
    search = json.load(open(D + "/search.json")); arts = {}
    for f in glob.glob(D + "/j/*.json"):
        for x in json.load(open(f))["articles"]: arts[x["pmid"]] = x
    cfg = json.load(open(ROOT + "/site/config/specialties.json"))["specialties"]
    names = {s["id"]: s["name"] for s in cfg}; idx = json.load(open(D + "/index.json"))
    os.makedirs(W, exist_ok=True)
    ip = W + "/index.json"; wi = json.load(open(ip)) if os.path.exists(ip) else {"specialties": {}}
    built = 0
    for s in idx["specialties"]:
        sid = s["id"]; sd = f"{W}/{sid}"; os.makedirs(sd, exist_ok=True)
        cur = f"{sd}/{week}.json"
        if os.path.exists(cur) and not a.force: continue
        prev = sorted(p for p in glob.glob(sd + "/????-W??.json") if os.path.basename(p) != week + ".json")
        prev_pm = {x["pmid"] for x in json.load(open(prev[-1]))["papers"]} if prev else set()
        pick, ncand = select(sid, search, arts, today, prev_pm)
        if not pick: print("no candidates for", sid); continue
        papers = [paper_json(e, x) for e, x in pick]
        doc = {"specialty": sid, "name": names.get(sid, sid), "week": week, "range": rng, "generated": datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"),
               "candidates": ncand, "window_days": 30, "papers": papers}
        json.dump(doc, open(cur, "w"), ensure_ascii=False, indent=1)
        pdf = f"{sd}/{week}.pdf"; make_pdf(pdf, doc["name"], week, rng, papers, a.site_url); shutil.copyfile(pdf, f"{sd}/latest.pdf")
        weeks = sorted(os.path.basename(p)[:-5] for p in glob.glob(sd + "/????-W??.json"))
        wi["specialties"][sid] = {"name": doc["name"], "week": week, "weeks": weeks[-12:], "range": rng}; built += 1
        print("built", sid, week, "papers", len(papers), "of", ncand, "candidates")
    wi["updated"] = datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"); wi["week"] = week
    json.dump(wi, open(ip, "w"), ensure_ascii=False, indent=1); print("specialties built:", built)

if __name__ == "__main__": main()
