# Test report (live site, 30 Nov 2026)
Real-browser suite `tests/e2e.py` against https://surgifeed.github.io/ : 72 passed, 0 failed.
Covers: all 5 specialties load with papers, filters, follow, show more, search, journal page, article page, cite/share, Compare (CSV, copy, print, clear), Slides (.pptx generated), offline library (save, open offline, remove, export), full text gate (open-licence PMID 42657589 shows full text; paywalled PMID 42962210 stays abstract-only), About, 404, no console errors.
Data: 1139 papers, every configured journal returned 20 papers (daily Action run 46478204488 succeeded).
Not verified: phone PWA install on a real device; AI summaries (off by design).

## Accounts and notifications (live, 30 Nov 2026)
`tests/accounts_test.py` against the live site with the real Firebase project: 12/12 passed (sign-in options, guest data kept, new account merges guest follows and reading, state survives reload, fresh device is a guest, in-site bell counts new papers for followed specialties and clears on "mark all as seen", preference changes save to the account, mark unread, delete account).
`tests/rules_test.py` (Firestore rules, live): all passed. Another user and anonymous requests get 403 on reading or writing someone's profile, user list is denied, owner access works.
`tests/e2e.py`: 72 passed, 0 failed.
Not tested: real Google popup and real email-link delivery (need a person's inbox). Email digest is switched off by decision; `scripts/digest.py --dry-run` was run against the live user list.

## Evidence labels and weekly top 5 (30 Nov 2026)
`tests/evidence_weekly_test.py`: rule tests (RCT, meta-analysis beats review, multicentre/comparative alone give no design, case report/editorial limited, trial phases, guideline); all 1240 stored labels equal the rule applied to PubMed's own publication types (0 mismatches); weekly list for all 5 specialties (5 papers each, in specialty, strongest design first, no editorials, real PDF); in the browser: labels on cards, star on strongest, "strongest only" filter, "strongest first" sort, search filter, article page shows the PubMed types, weekly page, PDF download, slides (.pptx) download, specialty tabs, no JS errors.
