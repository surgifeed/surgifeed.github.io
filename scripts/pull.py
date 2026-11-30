#!/usr/bin/env python3
"""SurgiFeed daily pull. Reads site/config/specialties.json, asks PubMed (E-utilities)
for the newest papers of each journal, adds open-access info from Europe PMC, and writes
JSON into site/data/. Python 3 standard library only.

Usage: python3 scripts/pull.py [--only colorectal] [--per-journal 20]
Optional env: NCBI_API_KEY (raises limit to 10 req/s), NCBI_EMAIL (sent to NCBI).
"""
import json, os, re, sys, time, hashlib, argparse, datetime, urllib.parse, urllib.request
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = os.path.join(ROOT, "site", "config", "specialties.json")
OUT = os.path.join(ROOT, "site", "data")
EUTILS = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/"
EPMC = "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
API_KEY = os.environ.get("NCBI_API_KEY", "")
EMAIL = os.environ.get("NCBI_EMAIL", "")
DELAY = 0.12 if API_KEY else 0.4
_last = [0.0]

def http(url, data=None, tries=4):
    for i in range(tries):
        wait = DELAY - (time.time() - _last[0])
        if wait > 0: time.sleep(wait)
        _last[0] = time.time()
        try:
            req = urllib.request.Request(url, data=data, headers={"User-Agent": "SurgiFeed/1.0 (education; github.com/surgifeed)"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except Exception as e:
            if i == tries - 1: raise
            time.sleep(2 * (i + 1))

def eparams(d):
    d = dict(d, tool="surgifeed")
    if API_KEY: d["api_key"] = API_KEY
    if EMAIL: d["email"] = EMAIL
    return urllib.parse.urlencode(d)

def esearch(term, n):
    q = eparams({"db": "pubmed", "term": term, "sort": "pub_date", "retmax": n, "retmode": "json"})
    j = json.loads(http(EUTILS + "esearch.fcgi?" + q))
    return j["esearchresult"].get("idlist", []), int(j["esearchresult"].get("count", 0))

def efetch(pmids):
    q = eparams({"db": "pubmed", "id": ",".join(pmids), "retmode": "xml"})
    return ET.fromstring(http(EUTILS + "efetch.fcgi?" + q))

def txt(e):
    return re.sub(r"\s+", " ", "".join(e.itertext())).strip() if e is not None else ""

MONTHS = {m: i + 1 for i, m in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split())}

def pubdate(art):
    ad = art.find("MedlineCitation/Article/ArticleDate")
    def mk(y, m, d): return "%s-%02d-%02d" % (y, m or 1, d or 1)
    if ad is not None and ad.findtext("Year"):
        return mk(ad.findtext("Year"), int(ad.findtext("Month") or 1), int(ad.findtext("Day") or 1))
    pd = art.find("MedlineCitation/Article/Journal/JournalIssue/PubDate")
    if pd is not None:
        y = pd.findtext("Year")
        if y:
            m = pd.findtext("Month") or "1"
            m = int(m) if m.isdigit() else MONTHS.get(m[:3], 1)
            return mk(y, m, int(pd.findtext("Day") or 1))
        ml = pd.findtext("MedlineDate") or ""
        mm = re.search(r"(\d{4})", ml)
        if mm: return mk(mm.group(1), 1, 1)
    return ""

from evidence import classify
def study_type(ptypes):
    return classify(ptypes)[0]

def parse(root):
    out = {}
    for pa in root.findall("PubmedArticle"):
        mc = pa.find("MedlineCitation")
        pmid = mc.findtext("PMID")
        art = mc.find("Article")
        abs_parts = []
        for at in art.findall("Abstract/AbstractText"):
            abs_parts.append({"label": (at.get("Label") or "").strip(), "text": txt(at)})
        authors = []
        for a in art.findall("AuthorList/Author"):
            if a.findtext("LastName"):
                authors.append((a.findtext("LastName") + " " + (a.findtext("Initials") or "")).strip())
            elif a.findtext("CollectiveName"):
                authors.append(a.findtext("CollectiveName"))
        doi = ""
        for e in art.findall("ELocationID"):
            if e.get("EIdType") == "doi": doi = (e.text or "").strip()
        if not doi:
            for e in pa.findall("PubmedData/ArticleIdList/ArticleId"):
                if e.get("IdType") == "doi": doi = (e.text or "").strip()
        ptypes = [txt(e) for e in art.findall("PublicationTypeList/PublicationType")]
        mesh = [txt(e) for e in mc.findall("MeshHeadingList/MeshHeading/DescriptorName")]
        j = art.find("Journal")
        ji = art.find("Journal/JournalIssue")
        out[pmid] = {
            "pmid": pmid, "title": txt(art.find("ArticleTitle")), "abstract": abs_parts,
            "authors": authors[:40], "author_count": len(authors),
            "journal": txt(j.find("Title")), "journal_abbr": j.findtext("ISOAbbreviation") or "",
            "volume": ji.findtext("Volume") or "", "issue": ji.findtext("Issue") or "",
            "pages": art.findtext("Pagination/MedlinePgn") or "",
            "date": pubdate(pa), "doi": doi, "types": ptypes, "study_type": study_type(ptypes), "ev": classify(ptypes)[1], "ev_rank": classify(ptypes)[2],
            "mesh": mesh[:12], "lang": art.findtext("Language") or "",
            "retracted": any("Retract" in t for t in ptypes) or mc.find("CommentsCorrectionsList/CommentsCorrections[@RefType='RetractionIn']") is not None,
            "copyright": txt(art.find("Abstract/CopyrightInformation")),
            "oa": False, "license": "", "pmcid": "",
        }
    return out

def epmc_enrich(arts):
    ids = list(arts)
    for i in range(0, len(ids), 25):
        chunk = ids[i:i + 25]
        q = "(" + " OR ".join("EXT_ID:" + p for p in chunk) + ") AND SRC:MED"
        url = EPMC + "?" + urllib.parse.urlencode({"query": q, "resultType": "core", "format": "json", "pageSize": 100})
        try:
            j = json.loads(http(url))
        except Exception as e:
            print("  europepmc failed:", e, file=sys.stderr); continue
        for r in j.get("resultList", {}).get("result", []):
            a = arts.get(r.get("pmid"))
            if not a: continue
            lic = (r.get("license") or "").strip().lower()
            a["pmcid"] = r.get("pmcid") or ""
            a["oa"] = r.get("isOpenAccess") == "Y"
            a["license"] = lic
            # Full text may be shown in the site only for open Creative Commons style licences.
            a["fulltext_ok"] = bool(a["pmcid"]) and a["oa"] and lic.startswith("cc")
            if not a["doi"] and r.get("doi"): a["doi"] = r["doi"]
    for a in arts.values():
        a.setdefault("fulltext_ok", False)

def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only"); ap.add_argument("--per-journal", type=int); ap.add_argument("--resume", action="store_true", help="skip journals fetched in the last 6 hours")
    args = ap.parse_args()
    cfg = json.load(open(CFG))
    n = args.per_journal or cfg.get("articles_per_journal", 20)
    specs = [s for s in cfg["specialties"] if s.get("enabled", True) and (not args.only or s["id"] == args.only)]
    os.makedirs(os.path.join(OUT, "j"), exist_ok=True); os.makedirs(os.path.join(OUT, "s"), exist_ok=True)
    units = {}  # key -> dict
    for s in specs:
        for jn in s["journals"]:
            topic = s["topic"] if jn.get("general") else ""
            key = slug(jn["pubmed"] + ("-" + hashlib.md5(topic.encode()).hexdigest()[:6] if topic else ""))
            units.setdefault(key, {"key": key, "name": jn["name"], "pubmed": jn["pubmed"], "topic": topic, "general": bool(jn.get("general"))})
            jn["_key"] = key
    now = datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")
    report = []; fails = 0
    for key, u in units.items():
        fp = os.path.join(OUT, "j", key + ".json")
        if args.resume and os.path.exists(fp) and time.time() - os.path.getmtime(fp) < 6 * 3600:
            print("SKIP (fresh)", u["name"]); continue
        term = '"%s"[ta] AND hasabstract AND english[lang]' % u["pubmed"]
        if u["topic"]: term += " AND " + u["topic"]
        try:
            ids, total = esearch(term, n)
            arts = parse(efetch(ids)) if ids else {}
            epmc_enrich(arts)
            ordered = [arts[i] for i in ids if i in arts]
            titles = sorted({a["journal"] for a in ordered})
            json.dump({"key": key, "name": u["name"], "pubmed": u["pubmed"], "topic": bool(u["topic"]), "general": u["general"],
                       "pubmed_journal_titles": titles, "total_matches": total, "updated": now, "articles": ordered},
                      open(os.path.join(OUT, "j", key + ".json"), "w"), ensure_ascii=False, separators=(",", ":"))
            print("OK  %-45s %2d papers (matches %d) titles=%s" % (u["name"], len(ordered), total, titles[:2]))
            report.append({"key": key, "name": u["name"], "n": len(ordered)})
            if not ordered: print("WARN no results for", u["name"], file=sys.stderr)
        except Exception as e:
            fails += 1; print("FAIL", u["name"], e, file=sys.stderr)
    # per-specialty files + search index
    search = {}
    index = {"updated": now, "specialties": []}
    for s in specs:
        jl = []; feed = {}
        for jn in s["journals"]:
            p = os.path.join(OUT, "j", jn["_key"] + ".json")
            if not os.path.exists(p): continue
            d = json.load(open(p))
            jl.append({"key": d["key"], "name": jn["name"], "general": bool(jn.get("general")), "count": len(d["articles"]),
                       "latest": d["articles"][0]["date"] if d["articles"] else ""})
            for a in d["articles"]:
                feed.setdefault(a["pmid"], (a, d["key"]))
                e = search.setdefault(a["pmid"], {"p": a["pmid"], "t": a["title"], "j": a["journal_abbr"] or a["journal"], "d": a["date"],
                      "a": a["authors"][:3], "k": d["key"], "s": [], "oa": int(a["oa"]), "st": a["study_type"], "ev": a.get("ev", "u"), "er": a.get("ev_rank", 99), "m": a["mesh"][:6]})
                if s["id"] not in e["s"]: e["s"].append(s["id"])
        latest = sorted(feed.values(), key=lambda x: x[0]["date"], reverse=True)[:40]
        json.dump({"id": s["id"], "name": s["name"], "short": s.get("short", s["name"]), "description": s.get("description", ""),
                   "updated": now, "journals": jl, "latest": [{"pmid": a["pmid"], "k": k} for a, k in latest]},
                  open(os.path.join(OUT, "s", s["id"] + ".json"), "w"), ensure_ascii=False, separators=(",", ":"))
        index["specialties"].append({"id": s["id"], "name": s["name"], "short": s.get("short", s["name"]),
                                     "description": s.get("description", ""), "journals": len(jl), "papers": len(feed)})
    index["papers_total"] = len(search)
    json.dump(index, open(os.path.join(OUT, "index.json"), "w"), ensure_ascii=False, indent=1)
    # "ad" = the day this paper first appeared on the site (drives the "new since your last visit" bell)
    prev_path = os.path.join(OUT, "search.json"); prev = {}
    try: prev = {e["p"]: e for e in json.load(open(prev_path))}
    except Exception: pass
    today = datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")
    for pm, e in search.items():
        e["ad"] = prev[pm].get("ad", "2000-01-01T00:00:00Z") if pm in prev else (today if prev else "2000-01-01T00:00:00Z")
    json.dump(sorted(search.values(), key=lambda e: e["d"], reverse=True), open(os.path.join(OUT, "search.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    print("done: %d journals, %d papers, %d failures" % (len(units), len(search), fails))
    sys.exit(1 if fails and fails == len(units) else 0)

if __name__ == "__main__":
    main()
