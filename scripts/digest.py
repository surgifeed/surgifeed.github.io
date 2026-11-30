#!/usr/bin/env python3
"""Email digest. Run after scripts/pull.py in the daily Action.
Finds papers that are new since the previous search.json (--prev), and emails each opted-in user ONLY the new papers
in the specialties that user follows, and ONLY to that user. Sends nothing when there is nothing new.
Reads users through a dedicated low-privilege Firebase user (rules let it read users and write only lastDigestAt).
Env: FIREBASE_BOT_PASSWORD, BREVO_API_KEY, SENDER_EMAIL, SENDER_NAME (optional), SITE_URL (optional).
Config: site/config/site.json (firebase). Use --dry-run to print instead of sending."""
import argparse, json, os, sys, time, urllib.request, urllib.error, html

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BOT = "digest-bot@surgifeed.example.com"

def http(url, data=None, headers=None, method=None):
    h = {"Content-Type": "application/json"}; h.update(headers or {})
    req = urllib.request.Request(url, data=json.dumps(data).encode() if data is not None else None, headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            b = r.read(); return json.loads(b) if b else {}
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method or 'GET'} {url.split('?')[0]} -> {e.code} {e.read()[:200]!r}")

def val(f):
    if "stringValue" in f: return f["stringValue"]
    if "booleanValue" in f: return f["booleanValue"]
    if "integerValue" in f: return int(f["integerValue"])
    if "arrayValue" in f: return [val(x) for x in f["arrayValue"].get("values", [])]
    return None

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--prev", required=True); ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--only-email", help="send only to this user (testing)"); ap.add_argument("--force-new", type=int, help="testing: treat the N newest papers as new")
    a = ap.parse_args()
    cfg = json.load(open(f"{ROOT}/site/config/site.json")); fbc = cfg["firebase"]
    cur = json.load(open(f"{ROOT}/site/data/search.json"))
    if a.force_new: new = sorted(cur, key=lambda e: e["d"], reverse=True)[:a.force_new]
    else:
        if not os.path.exists(a.prev): print("no previous index; nothing to compare, no emails"); return
        old = {e["p"] for e in json.load(open(a.prev))}
        if not old: print("empty previous index; no emails"); return
        new = [e for e in cur if e["p"] not in old]
    print("new papers:", len(new))
    if not new: print("nothing new, no emails sent"); return
    site = os.environ.get("SITE_URL") or "https://surgifeed.github.io/"
    names = {s["id"]: s["name"] for s in json.load(open(f"{ROOT}/site/config/specialties.json"))["specialties"]}
    sign = http("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + fbc["apiKey"],
                {"email": BOT, "password": os.environ["FIREBASE_BOT_PASSWORD"], "returnSecureToken": True})
    tok = {"Authorization": "Bearer " + sign["idToken"]}
    base = f"https://firestore.googleapis.com/v1/projects/{fbc['projectId']}/databases/(default)/documents/users"
    users, pt = [], ""
    while True:
        r = http(base + "?pageSize=300" + (("&pageToken=" + pt) if pt else ""), headers=tok)
        users += r.get("documents", []); pt = r.get("nextPageToken", "")
        if not pt: break
    sent = 0
    for d in users:
        f = d.get("fields", {}); uid = d["name"].split("/")[-1]
        email = val(f.get("email", {})) ; fol = val(f.get("follows", {})) or []
        if not email or val(f.get("notifyEmail", {"booleanValue": True})) is False or not fol: continue
        if a.only_email and email != a.only_email: continue
        mine = [e for e in new if any(s in fol for s in e["s"])][:15]
        if not mine: continue
        rows = "".join(f'<p style="margin:0 0 14px"><a href="{site}#/a/{html.escape(e["k"])}/{e["p"]}" style="color:#14274a;font-weight:bold;text-decoration:none">{html.escape(e["t"])}</a><br><span style="color:#5f6b7d;font-size:13px">{html.escape(e["j"])} · {e["d"]} · {"Open access" if e.get("oa") else "Abstract on SurgiFeed"}</span></p>' for e in mine)
        specs = ", ".join(names.get(s, s) for s in fol)
        body = f'<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#1b2433"><h2 style="font-family:Georgia,serif;color:#14274a">{len(mine)} new paper{"s" if len(mine)!=1 else ""} for you</h2><p style="color:#5f6b7d;font-size:13px">In: {html.escape(specs)}</p>{rows}<hr style="border:0;border-top:1px solid #dcd8cf"><p style="font-size:12px;color:#5f6b7d">You get this because you follow these specialties on <a href="{site}">SurgiFeed UK</a>. <a href="{site}#/account">Change what you follow or switch these emails off</a>. Educational use only.</p></div>'
        subj = f"SurgiFeed: {len(mine)} new paper{'s' if len(mine)!=1 else ''} in your specialties"
        if a.dry_run: print("DRY", email, len(mine), subj); continue
        http("https://api.brevo.com/v3/smtp/email", {"sender": {"email": os.environ["SENDER_EMAIL"], "name": os.environ.get("SENDER_NAME", "SurgiFeed UK")},
             "to": [{"email": email}], "subject": subj, "htmlContent": body, "headers": {"List-Unsubscribe": f"<{site}#/account>"}},
             {"api-key": os.environ["BREVO_API_KEY"]})
        http(f"{base}/{uid}?updateMask.fieldPaths=lastDigestAt", {"fields": {"lastDigestAt": {"integerValue": str(int(time.time() * 1000))}}}, tok, "PATCH")
        sent += 1; print("sent to one user; papers:", len(mine))
    print("emails sent:", sent)

if __name__ == "__main__": main()
