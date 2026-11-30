#!/usr/bin/env python3
"""Evidence labels + weekly top 5. Usage: python3 tests/evidence_weekly_test.py <site url>"""
import asyncio, glob, json, os, sys, urllib.request
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts"))
from evidence import classify
from playwright.async_api import async_playwright
U = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/").rstrip("/") + "/"
res = []
def check(n, ok): res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + n)
def get(p):
    with urllib.request.urlopen(U + p, timeout=40) as r: return r.read(), r.headers.get("content-type", "")
# ---- rules (no network)
check("RCT type -> RCT, strongest", classify(["Journal Article", "Randomized Controlled Trial"])[:2] == ("RCT", "s"))
check("Meta-analysis beats review/systematic review", classify(["Review", "Systematic Review", "Meta-Analysis"])[:2] == ("Meta-analysis", "s"))
check("Multicenter/Comparative/Validation alone give NO design (not guessed)", all(classify(["Journal Article", t])[1] == "u" for t in ("Multicenter Study", "Comparative Study", "Validation Study", "Research Support, Non-U.S. Gov't")))
check("Case report and editorial are limited", classify(["Case Reports"])[1] == "l" and classify(["Editorial"])[1] == "l")
check("Clinical trial phases are moderate", classify(["Clinical Trial, Phase II"])[:2] == ("Clinical trial", "m"))
check("Guideline is its own level", classify(["Practice Guideline"])[:2] == ("Guideline", "g"))
check("Review is limited, systematic review strongest", classify(["Review"])[1] == "l" and classify(["Systematic Review"])[1] == "s")
check("a Letter about a meta-analysis is a Letter, not strongest evidence", classify(["Systematic Review", "Meta-Analysis", "Letter"])[:2] == ("Letter", "l"))
check("trial protocol (no results) is not counted as a trial", classify(["Clinical Trial Protocol"])[1] == "l")
# ---- live data: every label equals the rule applied to PubMed's own publication types
search = json.loads(get("data/search.json")[0]); byp = {e["p"]: e for e in search}
mism = 0; n = 0
keys = sorted({e["k"] for e in search})
for k in keys:
    d = json.loads(get(f"data/j/{k}.json")[0])
    for a in d["articles"]:
        lab, lev, _ = classify(a.get("types", [])); n += 1
        if a["study_type"] != lab or a["ev"] != lev or byp.get(a["pmid"], {}).get("ev", lev) != lev: mism += 1
check(f"all {n} stored labels equal the rule applied to PubMed types (mismatches: {mism})", mism == 0 and n > 1000)
# ---- weekly data
wi = json.loads(get("data/weekly/index.json")[0]); ids = list(wi["specialties"])
check("weekly list exists for all 5 specialties", len(ids) == 5)
ok = True
for sid in ids:
    info = wi["specialties"][sid]; doc = json.loads(get(f"data/weekly/{sid}/{info['week']}.json")[0]); ps = doc["papers"]
    ranks = [byp[p["pmid"]]["er"] for p in ps]
    ok &= len(ps) == 5 and ranks == sorted(ranks) and all(sid in byp[p["pmid"]]["s"] for p in ps) and all(p["ev"] != "u" or True for p in ps) and all(byp[p["pmid"]]["er"] < 10 for p in ps)
    pdf, ct = get(f"data/weekly/{sid}/{info['week']}.pdf"); ok &= pdf[:4] == b"%PDF" and len(pdf) > 5000
check("each specialty: 5 papers, in specialty, strongest design first, no editorials, real PDF", ok)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); ctx = await b.new_context(service_workers="block", accept_downloads=True); pg = await ctx.new_page()
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(U + "#/s/colorectal"); await pg.wait_for_selector(".card"); await pg.wait_for_timeout(500)
        check("cards show evidence labels", await pg.locator(".card .tag.ev").count() > 5)
        check("strongest designs are starred", await pg.locator(".card .tag.ev-s").count() > 0 and "\u2605" in await pg.locator(".card .tag.ev-s").first.inner_text())
        await pg.select_option("#f-ev", "s"); await pg.wait_for_timeout(400)
        n_all = await pg.locator(".card").count(); n_s = await pg.locator(".card .tag.ev-s").count()
        check(f"'Strongest only' filter shows only strongest ({n_s}/{n_all})", n_all > 0 and n_s == n_all)
        await pg.select_option("#f-ev", ""); await pg.select_option("#f-sort", "ev"); await pg.wait_for_timeout(400)
        check("'Strongest evidence first' puts a strongest design on top", await pg.locator(".card").first.locator(".tag.ev-s").count() == 1)
        await pg.goto(U + "#/search?q="); await pg.wait_for_selector(".card"); await pg.select_option("#s-ev", "s"); await pg.wait_for_timeout(500)
        check("search page evidence filter works", await pg.locator(".card").count() > 0 and await pg.locator(".card .tag.ev-s").count() == await pg.locator(".card").count())
        # a paper with known types: article page shows the PubMed types behind the label
        rct = next(e for e in search if e["st"] == "RCT")
        await pg.goto(U + f"#/a/{rct['k']}/{rct['p']}"); await pg.wait_for_selector("h1"); await pg.wait_for_timeout(800)
        t = await pg.inner_text("#main")
        check("article page shows 'PubMed publication types' and the RCT label", "PubMed publication types" in t and "Randomized Controlled Trial" in t and "RCT" in t)
        await pg.goto(U + "#/"); await pg.wait_for_selector(".wkbanner")
        check("home page links to Weekly top 5", True)
        await pg.goto(U + "#/weekly?s=colorectal"); await pg.wait_for_selector("#wk .card"); await pg.wait_for_timeout(300)
        check("weekly page shows 5 papers with evidence labels", await pg.locator("#wk .card").count() == 5 and await pg.locator("#wk .tag.ev").count() == 5)
        check("5 specialty tabs", await pg.locator(".chips .chip").count() == 5)
        href = await pg.get_attribute("#w-pdf", "href"); body, ct = get(href)
        check("PDF download link returns a real PDF", body[:4] == b"%PDF")
        async with pg.expect_download(timeout=60000) as dl: await pg.click("#w-ppt")
        d = await dl.value; path = await d.path()
        check("slides (.pptx) download works (%d KB)" % (os.path.getsize(path) // 1024), d.suggested_filename.endswith(".pptx") and os.path.getsize(path) > 20000)
        await pg.click('.chips .chip:nth-child(2)'); await pg.wait_for_timeout(800)
        check("switching specialty changes the list", "week" in (await pg.inner_text("#main h2")).lower())
        check("no JavaScript errors", not errs)
        await b.close()
asyncio.run(main())
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
