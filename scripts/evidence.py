"""Evidence label for a paper, taken ONLY from the PubMed "publication types" (PubMed's own tags). Nothing is guessed from the abstract.
Order = strength of design, strongest first. A paper gets the strongest label among its PubMed types.
Types that describe the setting or purpose, not the design (Multicenter Study, Comparative Study, Validation Study,
Evaluation Study, Research Support, Video-Audio Media), are ignored. If no design type is present the label is
"Not stated by PubMed" (we do not infer cohort or case-control from the abstract)."""
# (rank, PubMed type test, label, level)
# level: s = strongest design, g = guideline/consensus, m = moderate, l = limited, u = not stated
RULES = [
    (1, lambda t: t in ("Meta-Analysis", "Network Meta-Analysis"), "Meta-analysis", "s"),
    (2, lambda t: t == "Systematic Review", "Systematic review", "s"),
    (3, lambda t: t == "Randomized Controlled Trial", "RCT", "s"),
    (4, lambda t: t in ("Practice Guideline", "Guideline"), "Guideline", "g"),
    (5, lambda t: t in ("Consensus Statement", "Consensus Development Conference"), "Consensus statement", "g"),
    (5.5, lambda t: t == "Clinical Trial Protocol", "Study protocol (no results)", "l"),
    (6, lambda t: t.startswith("Clinical Trial") and t != "Clinical Trial Protocol" or t in ("Controlled Clinical Trial", "Pragmatic Clinical Trial", "Equivalence Trial"), "Clinical trial", "m"),
    (7, lambda t: t == "Observational Study", "Observational study", "m"),
    (8, lambda t: t in ("Review", "Scoping Review"), "Review", "l"),
    (9, lambda t: t == "Case Reports", "Case report", "l"),
    (10, lambda t: t == "Editorial", "Editorial", "l"),
    (11, lambda t: t == "Letter", "Letter", "l"),
    (12, lambda t: t == "Comment", "Comment", "l"),
]
UNSTATED = (99, "Not stated by PubMed", "u")
LEVELS = {
    "s": "Strongest designs: systematic reviews, meta-analyses and randomised trials",
    "g": "Guidelines and consensus statements",
    "m": "Non-randomised trials and observational studies",
    "l": "Reviews, case reports, editorials, letters and comments",
    "u": "PubMed gives no study design for this paper",
}
OPINION = ("Letter", "Editorial", "Comment")
def classify(ptypes):
    """-> (label, level, rank). A paper PubMed also tags Letter, Editorial or Comment is a short opinion piece, so those tags win
    (e.g. a "Letter to the Editor" about a meta-analysis is not itself a meta-analysis)."""
    if any(t in OPINION for t in ptypes or []):
        ptypes = [t for t in ptypes if t in OPINION]
    best = UNSTATED
    for t in ptypes or []:
        for rank, test, label, level in RULES:
            if test(t) and rank < best[0]:
                best = (rank, label, level)
    return best[1], best[2], best[0]
