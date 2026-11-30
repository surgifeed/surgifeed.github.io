#!/usr/bin/env python3
"""Recompute the evidence label of every stored paper from its saved PubMed publication types (no network).
Run after changing scripts/evidence.py. Updates site/data/j/*.json and site/data/search.json."""
import glob, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from evidence import classify
D = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "site", "data")
info = {}
for f in glob.glob(D + "/j/*.json"):
    d = json.load(open(f))
    for a in d["articles"]:
        lab, lev, rk = classify(a.get("types", []))
        a["study_type"], a["ev"], a["ev_rank"] = lab, lev, rk; info[a["pmid"]] = (lab, lev, rk)
    json.dump(d, open(f, "w"), ensure_ascii=False, separators=(",", ":"))
sf = D + "/search.json"; s = json.load(open(sf))
for e in s:
    if e["p"] in info: e["st"], e["ev"], e["er"] = info[e["p"]]
json.dump(s, open(sf, "w"), ensure_ascii=False, separators=(",", ":"))
import collections; print(collections.Counter(e["st"] for e in s).most_common())
