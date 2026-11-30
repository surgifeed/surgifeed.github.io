/* SurgiFeed UK front end. No build step. Everything it shows comes from config/*.json and data/*.json. */
(function () {
"use strict";
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const S = { cfg: null, specs: null, index: null, search: null, jcache: {}, jnames: {} };
const EPMC = "https://www.ebi.ac.uk/europepmc/webservices/rest/";

/* ---------- storage ---------- */
const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("sf_" + k)) ?? d; } catch (e) { return d; } },
  set(k, v) { localStorage.setItem("sf_" + k, JSON.stringify(v)); }
};
const DB = {
  _db: null,
  open() {
    return this._db ? Promise.resolve(this._db) : new Promise((res, rej) => {
      const r = indexedDB.open("surgifeed", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("papers", { keyPath: "pmid" });
      r.onsuccess = () => { this._db = r.result; res(r.result); };
      r.onerror = () => rej(r.error);
    });
  },
  async tx(mode, fn) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction("papers", mode); const st = t.objectStore("papers"); const rq = fn(st); t.oncomplete = () => res(rq && rq.result); t.onerror = () => rej(t.error); }); },
  all() { return this.tx("readonly", s => s.getAll()).then(x => x || []); },
  get(id) { return this.tx("readonly", s => s.get(id)); },
  put(o) { return this.tx("readwrite", s => s.put(o)); },
  del(id) { return this.tx("readwrite", s => s.delete(id)); }
};

/* ---------- helpers ---------- */
async function getJSON(path) {
  const r = await fetch(path, { cache: "no-cache" });
  if (!r.ok) throw new Error(path + " " + r.status);
  return r.json();
}
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2600); }
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fdate(d) { if (!d) return "date n/a"; const [y, m, dd] = d.split("-"); return (dd && dd !== "01" ? parseInt(dd) + " " : "") + MON[parseInt(m) - 1] + " " + y; }
function fupdated(iso) { if (!iso) return ""; const d = new Date(iso); return d.getUTCDate() + " " + MON[d.getUTCMonth()] + " " + d.getUTCFullYear() + ", " + String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0") + " UTC"; }
function authorsShort(a, n) { n = n || 3; if (!a || !a.length) return ""; return a.slice(0, n).join(", ") + (a.length > n ? " et al." : ""); }
function citation(a) {
  const au = a.authors.length > 6 ? a.authors.slice(0, 6).join(", ") + ", et al" : a.authors.join(", ");
  const yr = (a.date || "").slice(0, 4);
  return `${au}. ${a.title.replace(/\.$/, "")}. ${a.journal_abbr || a.journal}. ${yr}${a.volume ? ";" + a.volume : ""}${a.issue ? "(" + a.issue + ")" : ""}${a.pages ? ":" + a.pages : ""}.${a.doi ? " doi:" + a.doi : ""} PMID ${a.pmid}.`;
}
function absText(a) { return (a.abstract || []).map(p => (p.label ? p.label + ": " : "") + p.text).join(" "); }
function jurl(a) { return a.doi ? "https://doi.org/" + a.doi : "https://pubmed.ncbi.nlm.nih.gov/" + a.pmid + "/"; }
function pubmedJournalUrl(abbr) { return "https://pubmed.ncbi.nlm.nih.gov/?term=" + encodeURIComponent('"' + abbr + '"[ta]') + "&sort=date"; }
function sentences(t) { return (t || "").replace(/\s+/g, " ").match(/[^.!?]+(?:\([^)]*\))?[^.!?]*[.!?]+(?:\s|$)|[^.!?]+$/g) || []; }

async function getJournal(key) {
  if (S.jcache[key]) return S.jcache[key];
  const d = await getJSON("data/j/" + key + ".json");
  S.jcache[key] = d; return d;
}
async function getArticle(key, pmid) {
  try {
    if (key) { const j = await getJournal(key); const a = j.articles.find(x => x.pmid === pmid); if (a) return a; }
  } catch (e) { /* offline: try library */ }
  const rec = await DB.get(pmid).catch(() => null);
  if (rec) return rec.article;
  return null;
}

/* ---------- baskets (compare, slides) ---------- */
const Basket = {
  get(n) { return LS.get(n, []); },
  has(n, pmid) { return this.get(n).some(x => x.pmid === pmid); },
  toggle(n, pmid, key) {
    const b = this.get(n); const i = b.findIndex(x => x.pmid === pmid);
    const max = n === "compare" ? S.cfg.max_compare : S.cfg.max_slides_papers;
    if (i >= 0) { b.splice(i, 1); LS.set(n, b); badges(); return false; }
    if (b.length >= max) { toast("Maximum " + max + " papers. Remove one first."); return null; }
    b.push({ pmid, key }); LS.set(n, b); badges(); return true;
  },
  clear(n) { LS.set(n, []); badges(); }
};
async function badges() {
  for (const n of ["compare", "slides"]) { const c = Basket.get(n).length; const el = $("#b-" + n); el.hidden = !c; el.textContent = c; }
  try { const c = (await DB.all()).length; const el = $("#b-library"); el.hidden = !c; el.textContent = c; } catch (e) { }
}

/* ---------- article card ---------- */
const EVLEG = { s: "Strongest designs: systematic reviews, meta-analyses and randomised trials", g: "Guideline or consensus statement", m: "Non-randomised trial or observational study", l: "Review, case report, editorial, letter or comment", u: "PubMed does not give a study design for this paper" };
function evTag(e) {
  const lab = e.st || e.study_type || "", ev = e.ev;
  if (!ev) return `<span class="tag">${esc(lab || "Article")}</span>`;
  if (ev === "u") return '<span class="tag ev ev-u" title="' + EVLEG.u + '">Type not stated</span>';
  return `<span class="tag ev ev-${ev}" title="${esc(EVLEG[ev])}">${ev === "s" ? "&#9733; " : ""}${esc(lab)}</span>`;
}
function tagsHTML(e) {
  let t = "";
  if (e.retracted) t += '<span class="tag ret">Retracted</span>';
  t += evTag(e);
  if (window.SFAcct && SFAcct.isRead(e.p || e.pmid)) t += '<span class="tag rd">Read</span>';
  t += (e.oa) ? '<span class="tag oa">Open access</span>' : '<span class="tag">Subscription</span>';
  return t;
}
function cardHTML(e) {
  const pm = e.p || e.pmid, k = e.k || e.key;
  const inC = Basket.has("compare", pm), inS = Basket.has("slides", pm);
  return `<article class="card" data-pmid="${pm}" data-key="${esc(k)}">
  <div class="meta">${esc(e.j || e.journal_abbr)} · ${fdate(e.d || e.date)}</div>
  <h3><a href="#/a/${esc(k)}/${pm}">${esc(e.t || e.title)}</a></h3>
  <div class="meta">${esc(authorsShort(e.a || e.authors))}</div>
  <div class="tags">${tagsHTML(e)}</div>
  <div class="abs-slot"></div>
  <div class="actions">
    <button data-act="abs">Show abstract</button>
    <a class="btn" href="#/a/${esc(k)}/${pm}">Open</a>
    <button data-act="compare" class="${inC ? "on" : ""}">${inC ? "In compare" : "+ Compare"}</button>
    <button data-act="slides" class="${inS ? "on" : ""}">${inS ? "In slides" : "+ Slides"}</button>
    <button data-act="save">Save offline</button>
  </div></article>`;
}
function absHTML(a) {
  if (!a.abstract || !a.abstract.length) return '<p class="muted">No abstract in PubMed for this record.</p>';
  return '<div class="abs">' + a.abstract.map(p => (p.label ? `<b>${esc(p.label)}</b> ` : "") + esc(p.text)).join("<br><br>") + "</div>" +
    `<div class="meta">Abstract from PubMed. ${esc(a.copyright || "")} Source: <a href="https://pubmed.ncbi.nlm.nih.gov/${a.pmid}/" target="_blank" rel="noopener">PubMed ${a.pmid}</a>.</div>`;
}
async function savePaper(key, pmid, withFull) {
  const a = await getArticle(key, pmid);
  if (!a) { toast("Could not load this paper."); return; }
  const prev = await DB.get(pmid).catch(() => null);
  const rec = { pmid, key, article: a, savedAt: Date.now(), fulltext: prev && prev.fulltext || null };
  if (withFull && S.lastFT && S.lastFT.pmid === pmid) rec.fulltext = S.lastFT.ft;
  else if (withFull) {
    toast("Fetching and saving the open full text…");
    try { rec.fulltext = await fetchFullText(a); } catch (e) { toast("Full text not saved: " + e.message); }
  }
  await DB.put(rec); badges();
  toast(rec.fulltext && withFull ? "Saved with open full text" : "Saved for offline reading");
}
function bindCards() {
  const root = $("#main"); if (root._bound) return; root._bound = true;
  root.addEventListener("click", async ev => {
    const b = ev.target.closest("button[data-act]"); if (!b) return;
    const card = b.closest(".card"); const pmid = card.dataset.pmid, key = card.dataset.key;
    const act = b.dataset.act;
    if (act === "abs") {
      const slot = $(".abs-slot", card);
      if (slot.innerHTML) { slot.innerHTML = ""; b.textContent = "Show abstract"; return; }
      slot.innerHTML = '<p class="muted">Loading…</p>';
      const a = await getArticle(key, pmid); slot.innerHTML = a ? absHTML(a) : '<p class="muted">Could not load.</p>'; b.textContent = "Hide abstract";
    } else if (act === "compare" || act === "slides") {
      const r = Basket.toggle(act, pmid, key);
      if (r === null) return;
      b.classList.toggle("on", r); b.textContent = r ? (act === "compare" ? "In compare" : "In slides") : (act === "compare" ? "+ Compare" : "+ Slides");
      toast(r ? "Added to " + act : "Removed from " + act);
    } else if (act === "save") { await savePaper(key, pmid, false); }
  });
}

/* ---------- pages ---------- */
function setNav(n) { $$("[data-nav]").forEach(a => a.classList.toggle("on", a.dataset.nav === n)); }
function view(html, nav) { $("#main").innerHTML = html; setNav(nav); window.scrollTo(0, 0); document.title = ($("#main h1") ? $("#main h1").textContent + " · " : "") + S.cfg.name; }
function follows() { return LS.get("follow", null); }
function enabledSpecs() { return S.index.specialties; }

function homePage() {
  const cfg = S.cfg, specs = enabledSpecs();
  const fol = follows();
  let feed = S.search.slice();
  const useFol = fol && fol.length;
  if (useFol) feed = feed.filter(e => e.s.some(s => fol.includes(s)));
  feed = feed.slice(0, 12);
  const all = S.cfgSpecs.specialties;
  view(`<section class="hero"><div class="kicker">${esc(cfg.audience)}</div><h1>${esc(cfg.tagline)}</h1>
   <p class="lead">Pick a specialty. See the newest papers from its journals, read the abstract first, then go to the full text. Updated every day from PubMed.</p></section>
   <a class="wkbanner" href="#/weekly"><b>Weekly top 5</b><span>The 5 strongest new papers in each specialty, ready for journal club. PDF and slides.</span></a>
   <h2>Specialties</h2>
   <div class="grid">${all.map(sp => { const ix = specs.find(x => x.id === sp.id); return ix ?
      `<a class="spec" href="#/s/${sp.id}"><h3>${esc(sp.name)}</h3><div class="muted small">${esc(sp.description)}</div><div class="n">${ix.journals} journals · ${ix.papers} papers</div></a>` :
      `<div class="spec soon"><h3>${esc(sp.name)}</h3><div class="muted small">${esc(sp.description)}</div><div class="n">Coming soon</div></div>`; }).join("")}</div>
   <h2>${useFol ? "Latest from specialties you follow" : "Latest papers"}</h2>
   <div id="feed">${feed.map(cardHTML).join("")}</div>
   <p><a class="btn" href="#/search?q=">Browse all ${S.search.length} papers</a></p>`, "home");
  bindCards($("#feed"));
}

function specPage(id, params) {
  const sp = S.specData[id]; if (!sp) return notFound();
  const keyToName = {}; sp.journals.forEach(j => keyToName[j.key] = j.name);
  const f = { oa: params.get("oa") === "1", j: params.get("j") || "", per: params.get("per") || "all", st: params.get("st") || "", ev: params.get("ev") || "", sort: params.get("sort") || "new" };
  let list = S.search.filter(e => e.s.includes(id));
  const types = [...new Set(list.map(e => e.st))].sort();
  const legend = '<p class="muted small evleg"><span class="tag ev ev-s">&#9733; Strongest</span> systematic reviews, meta-analyses, randomised trials. Labels come only from PubMed\'s own publication types. "Type not stated" means PubMed gives no design for the paper, so we do not guess.</p>';
  const fol = (follows() || []).includes(id);
  view(`<div class="crumbs"><a href="#/">Home</a> / ${esc(sp.short)}</div>
   <h1>${esc(sp.name)}</h1><p class="lead">${esc(sp.description)}</p>
   <div class="row"><button id="follow" class="${fol ? "on" : ""}">${fol ? "Following" : "Follow on home page"}</button>
   <span class="muted small">Updated ${esc(fupdated(sp.updated))}</span></div>
   <h2>Journals</h2><div class="chips">${sp.journals.map(j => `<a class="chip" href="#/j/${j.key}?s=${id}">${esc(j.name)}${j.general ? ' <span class="muted">(filtered)</span>' : ""}</a>`).join("")}</div>
   <p class="muted small">General surgery journals marked "filtered" show only papers on this specialty's topics. Coverage: the newest ${S.cfgSpecs.articles_per_journal} matching papers per journal that have an abstract in PubMed.</p>
   <h2>Latest papers</h2>${legend}
   <div class="filters">
     <label class="chk"><input type="checkbox" id="f-oa" ${f.oa ? "checked" : ""}> Open access only</label>
     <select id="f-j" aria-label="Journal"><option value="">All journals</option>${sp.journals.map(j => `<option value="${j.key}" ${f.j === j.key ? "selected" : ""}>${esc(j.name)}</option>`).join("")}</select>
     <select id="f-per" aria-label="Period">${[["all", "Any date"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["365", "Last year"]].map(([v, l]) => `<option value="${v}" ${f.per === v ? "selected" : ""}>${l}</option>`).join("")}</select>
     <select id="f-ev" aria-label="Evidence level"><option value="">All evidence levels</option><option value="s" ${f.ev === "s" ? "selected" : ""}>&#9733; Strongest designs only (SR, MA, RCT)</option><option value="sg" ${f.ev === "sg" ? "selected" : ""}>Strongest + guidelines</option><option value="m" ${f.ev === "m" ? "selected" : ""}>Trials and observational</option></select>
     <select id="f-sort" aria-label="Sort"><option value="new">Newest first</option><option value="ev" ${f.sort === "ev" ? "selected" : ""}>Strongest evidence first</option></select>
     <select id="f-st" aria-label="Study type"><option value="">All study types</option>${types.map(t => `<option ${f.st === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
     <button id="f-reset">Reset</button><span class="muted small" id="f-count"></span>
   </div><div id="list"></div><p><button id="more" hidden>Show more</button></p>`, "home");
  const apply = () => {
    let l = list;
    if (f.oa) l = l.filter(e => e.oa);
    if (f.j) l = l.filter(e => e.k === f.j);
    if (f.st) l = l.filter(e => e.st === f.st);
    if (f.ev) l = l.filter(e => f.ev === "sg" ? (e.ev === "s" || e.ev === "g") : e.ev === f.ev);
    if (f.per !== "all") { const cut = new Date(Date.now() - parseInt(f.per) * 864e5).toISOString().slice(0, 10); l = l.filter(e => e.d >= cut); }
    if (f.sort === "ev") l = l.slice().sort((x, y) => (x.er || 99) - (y.er || 99) || (y.d > x.d ? 1 : -1));
    return l;
  };
  let shown = 0; const PAGE = 20; let cur = [];
  const render = reset => {
    cur = apply(); if (reset) { shown = 0; $("#list").innerHTML = ""; }
    const next = cur.slice(shown, shown + PAGE); shown += next.length;
    $("#list").insertAdjacentHTML("beforeend", next.map(cardHTML).join(""));
    $("#f-count").textContent = cur.length + " papers";
    $("#more").hidden = shown >= cur.length;
    if (!cur.length) $("#list").innerHTML = '<p class="muted pad">No papers match these filters. Try Reset.</p>';
  };
  $("#f-oa").onchange = e => { f.oa = e.target.checked; render(true); };
  $("#f-j").onchange = e => { f.j = e.target.value; render(true); };
  $("#f-per").onchange = e => { f.per = e.target.value; render(true); };
  $("#f-st").onchange = e => { f.st = e.target.value; render(true); };
  $("#f-ev").onchange = e => { f.ev = e.target.value; render(true); };
  $("#f-sort").onchange = e => { f.sort = e.target.value; render(true); };
  $("#f-reset").onclick = () => { f.oa = false; f.j = ""; f.per = "all"; f.st = ""; f.ev = ""; f.sort = "new"; $("#f-ev").value = ""; $("#f-sort").value = "new"; $("#f-oa").checked = false; $("#f-j").value = ""; $("#f-per").value = "all"; $("#f-st").value = ""; render(true); };
  $("#more").onclick = () => render(false);
  $("#follow").onclick = e => { let fl = follows() || []; if (fl.includes(id)) fl = fl.filter(x => x !== id); else fl.push(id); LS.set("follow", fl); if (window.SFAcct) SFAcct.setFollows(fl); newCount(); const on = fl.includes(id); e.target.classList.toggle("on", on); e.target.textContent = on ? "Following" : "Follow on home page"; toast(on ? "You will see " + sp.short + " on the home page" : "Unfollowed"); };
  bindCards($("#main")); render(true);
}

async function journalPage(key, params) {
  let j; try { j = await getJournal(key); } catch (e) { return notFound(); }
  const sid = params.get("s");
  const sp = sid && S.specData[sid];
  view(`<div class="crumbs"><a href="#/">Home</a> / ${sp ? `<a href="#/s/${sid}">${esc(sp.short)}</a> / ` : ""}${esc(j.name)}</div>
   <h1>${esc(j.name)}</h1>
   <p class="lead">The latest ${j.articles.length} papers${j.topic ? " on this specialty's topics" : ""}, newest first.</p>
   <div class="row"><a class="btn" target="_blank" rel="noopener" href="${pubmedJournalUrl(j.pubmed)}">All papers on PubMed</a>
   <span class="muted small">Updated ${esc(fupdated(j.updated))}</span></div>
   <div id="list">${j.articles.map(a => cardHTML({ p: a.pmid, k: key, t: a.title, j: a.journal_abbr, d: a.date, a: a.authors, oa: a.oa, st: a.study_type, ev: a.ev, retracted: a.retracted })).join("")}</div>`, "home");
  bindCards($("#list"));
}

async function articlePage(key, pmid) {
  view('<p class="muted pad">Loading…</p>', "home");
  const a = await getArticle(key, pmid);
  if (!a) return view('<h1>Paper not found</h1><p>It may not be in the current data, and it is not saved offline. <a href="#/">Go home</a>.</p>', "home");
  if (window.SFAcct) SFAcct.mark(a, key, "read");
  const rec = await DB.get(pmid).catch(() => null);
  const inC = Basket.has("compare", pmid), inS = Basket.has("slides", pmid);
  const ftOK = a.fulltext_ok && S.cfg.features.fulltext;
  view(`<div class="crumbs"><a href="#/">Home</a> / <a href="#/j/${esc(key)}">${esc(a.journal_abbr || a.journal)}</a></div>
   <div class="meta">${esc(a.journal)} · ${fdate(a.date)}${a.volume ? " · " + esc(a.volume) + (a.issue ? "(" + esc(a.issue) + ")" : "") : ""}${a.pages ? ":" + esc(a.pages) : ""}</div>
   <h1>${esc(a.title)}</h1>
   <div class="meta">${esc(a.authors.slice(0, 12).join(", "))}${a.author_count > 12 ? ", et al." : ""}</div>
   <div class="tags">${tagsHTML(a)}${a.license ? `<span class="tag oa">${esc(a.license.toUpperCase())}</span>` : ""}</div>
   ${(a.types || []).length ? `<p class="muted small">PubMed publication types: ${esc(a.types.join(", "))}. The evidence label above comes from these.</p>` : ""}
   ${a.retracted ? '<div class="box warn"><b>This record is marked as retracted or has a retraction notice in PubMed.</b> Do not rely on it.</div>' : ""}
   <h2>Abstract</h2>${absHTML(a)}
   <div class="actions" id="aa">
     ${ftOK ? '<button class="pri" id="b-ft">Read full text here</button>' : ""}
     <a class="btn ${ftOK ? "" : "pri"}" target="_blank" rel="noopener" href="${esc(jurl(a))}">Open on journal site</a>
     <a class="btn" target="_blank" rel="noopener" href="https://pubmed.ncbi.nlm.nih.gov/${a.pmid}/">PubMed</a>
     ${a.pmcid ? `<a class="btn" target="_blank" rel="noopener" href="https://europepmc.org/article/PMC/${esc(a.pmcid)}">Europe PMC</a>` : ""}
     ${S.cfg.features.summaries ? '<button id="b-sum">Quick summary</button>' : ""}
     ${S.cfg.features.compare ? `<button id="b-cmp" class="${inC ? "on" : ""}">${inC ? "In compare" : "+ Compare"}</button>` : ""}
     ${S.cfg.features.slides ? `<button id="b-sl" class="${inS ? "on" : ""}">${inS ? "In slides" : "+ Slides"}</button>` : ""}
     ${S.cfg.features.offline ? '<button id="b-save">Save offline</button>' : ""}
     <button id="b-cite">Copy citation</button>
     <button id="b-share">Share</button>
   </div>
   ${!ftOK ? `<p class="muted small">${a.oa ? "This paper is free to read but does not carry an open licence that lets this site show the full text. " : "This paper is behind a subscription. "}Use the journal site button for the full text.</p>` : ""}
   <div id="sum"></div><div id="ft"></div>`, "home");
  if (ftOK) $("#b-ft").onclick = () => showFullText(a, rec && rec.fulltext);
  if ($("#b-sum")) $("#b-sum").onclick = () => { $("#sum").innerHTML = summaryHTML(a); bindAI($("#sum"), [a]); };
  if ($("#b-cmp")) $("#b-cmp").onclick = e => { const r = Basket.toggle("compare", pmid, key); if (r === null) return; e.target.classList.toggle("on", r); e.target.textContent = r ? "In compare" : "+ Compare"; };
  if ($("#b-sl")) $("#b-sl").onclick = e => { const r = Basket.toggle("slides", pmid, key); if (r === null) return; e.target.classList.toggle("on", r); e.target.textContent = r ? "In slides" : "+ Slides"; };
  if ($("#b-save")) $("#b-save").onclick = () => savePaper(key, pmid, false);
  $("#b-cite").onclick = async () => { try { await navigator.clipboard.writeText(citation(a)); toast("Citation copied"); } catch (e) { prompt("Copy citation:", citation(a)); } };
  $("#b-share").onclick = async () => { const u = location.href; if (navigator.share) { try { await navigator.share({ title: a.title, url: u }); } catch (e) { } } else { try { await navigator.clipboard.writeText(u); toast("Link copied"); } catch (e) { prompt("Copy link:", u); } } };
  if (rec && rec.fulltext && ftOK) $("#ft").innerHTML = '<p class="muted small">Open full text is saved on this device.</p>';
}

/* ---------- full text (Europe PMC, open licence only) ---------- */
async function fetchFullText(a) {
  if (!a.fulltext_ok || !a.pmcid) throw new Error("no open licence for this paper");
  const sources = [
    "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&retmode=xml&tool=surgifeed&id=" + a.pmcid,
    EPMC + a.pmcid + "/fullTextXML"
  ];
  let xml = null, lastErr = "no answer";
  for (const u of sources) {
    const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch(u, { signal: ac.signal }); clearTimeout(tm);
      if (!r.ok) { lastErr = "service returned " + r.status; continue; }
      const d = new DOMParser().parseFromString(await r.text(), "text/xml");
      if (d.querySelector("parsererror") || !d.querySelector("body")) { lastErr = "full text not available from this service"; continue; }
      xml = d; break;
    } catch (e) { clearTimeout(tm); lastErr = "the service is not answering right now"; }
  }
  if (!xml) throw new Error(lastErr + ". Try again in a minute.");
  const lic = $$("license", xml).map(l => (l.getAttribute("xlink:href") || l.getAttribute("href") || "") + " " + l.textContent).join(" ").toLowerCase();
  const ok = /creativecommons|\bcc[ -]by|\bcc0|public domain/.test(lic) || /^cc/.test(a.license || "");
  if (!ok) throw new Error("open licence not confirmed in the full text file");
  const out = [];
  const body = xml.querySelector("body");
  if (!body) throw new Error("no full text body available");
  const walk = (sec, depth) => {
    for (const ch of Array.from(sec.children)) {
      if (ch.tagName === "title") out.push({ t: "h", d: depth, x: ch.textContent.trim() });
      else if (ch.tagName === "p") out.push({ t: "p", x: ch.textContent.replace(/\s+/g, " ").trim() });
      else if (ch.tagName === "sec") walk(ch, depth + 1);
      else if (ch.tagName === "list") $$("list-item", ch).forEach(li => out.push({ t: "p", x: "• " + li.textContent.replace(/\s+/g, " ").trim() }));
      else if (ch.tagName === "table-wrap") out.push({ t: "p", x: "[Table: " + (ch.querySelector("label") ? ch.querySelector("label").textContent : "") + " see source]" });
      else if (ch.tagName === "fig") out.push({ t: "p", x: "[Figure: see source]" });
    }
  };
  walk(body, 0);
  const text = out.filter(o => o.x).length;
  if (!text) throw new Error("full text was empty");
  return { blocks: out.filter(o => o.x), license: a.license, pmcid: a.pmcid, fetchedAt: Date.now(), source: "https://pmc.ncbi.nlm.nih.gov/articles/" + a.pmcid + "/" };
}
async function showFullText(a, saved) {
  const box = $("#ft"); box.innerHTML = '<p class="muted">Fetching open full text from PubMed Central…</p>';
  let ft = saved;
  try { if (!ft) ft = await fetchFullText(a); } catch (e) { box.innerHTML = `<div class="box warn">Full text could not be shown (${esc(e.message)}). <a target="_blank" rel="noopener" href="${esc(jurl(a))}">Open the journal site</a>.</div>`; return; }
  S.lastFT = { pmid: a.pmid, ft };
  box.innerHTML = `<div class="ft"><h2>Full text</h2>
    <div class="box">Open licence <b>${esc((ft.license || "").toUpperCase())}</b>. Source: <a target="_blank" rel="noopener" href="${esc(ft.source)}">PubMed Central ${esc(ft.pmcid)}</a>. Authors: ${esc(authorsShort(a.authors, 6))}. Cite the original paper when you reuse it.
    <div class="actions"><button id="ft-save">Save full text offline</button><button id="ft-txt">Download as text file</button></div></div>
    ${ft.blocks.map(b => b.t === "h" ? `<h2>${esc(b.x)}</h2>` : `<p>${esc(b.x)}</p>`).join("")}</div>`;
  $("#ft-save").onclick = () => savePaper(S.curKey, a.pmid, true);
  $("#ft-txt").onclick = () => download(a.pmid + "-fulltext.txt", `${a.title}\n${citation(a)}\nLicence: ${ft.license}\nSource: ${ft.source}\n\n` + ft.blocks.map(b => b.t === "h" ? "\n" + b.x.toUpperCase() : b.x).join("\n\n"));
}
function download(name, text, mime) { const b = new Blob([text], { type: mime || "text/plain" }); const u = URL.createObjectURL(b); const l = document.createElement("a"); l.href = u; l.download = name; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 2000); }

/* ---------- abstract analysis (no AI) ---------- */
function sectionOf(label) {
  const l = (label || "").toLowerCase();
  if (/background|introduction|objective|aim|purpose|context|importance|rationale/.test(l)) return "background";
  if (/method|design|setting|patients|participants|materials|data source|study selection|intervention/.test(l)) return "methods";
  if (/result|finding|outcome/.test(l)) return "results";
  if (/conclusion|interpretation|implication|discussion|significance/.test(l)) return "conclusion";
  return "other";
}
function structure(a) {
  const o = { background: [], methods: [], results: [], conclusion: [] };
  const ab = a.abstract || [];
  if (ab.some(p => p.label)) {
    ab.forEach(p => { const s = sectionOf(p.label); if (o[s]) o[s].push(p.text); else o.background.push(p.text); });
  } else {
    const ss = sentences(ab.map(p => p.text).join(" "));
    ss.forEach((s, i) => { if (i === ss.length - 1 && ss.length > 2) o.conclusion.push(s); else if (/\d/.test(s) && /(p\s*[<=>]|%|\bCI\b|odds|hazard|HR|OR\b|\bn\s*=)/i.test(s)) o.results.push(s); else if (/(retrospective|prospective|randomi|we (included|reviewed|performed|searched)|patients were|cohort)/i.test(s)) o.methods.push(s); else if (i < 2) o.background.push(s); else o.results.push(s); });
  }
  return o;
}
function bestResults(arr, n) {
  const ss = sentences(arr.join(" ")).map(x => x.trim()).filter(Boolean);
  const scored = ss.map((x, i) => ({ x, i, sc: (/\d/.test(x) ? 2 : 0) + (/(p\s*[<=>]|%|\bCI\b|odds|hazard|\bHR\b|\bOR\b|median|mean)/i.test(x) ? 2 : 0) + (/^(a total of|overall|in total)/i.test(x) ? 0 : 0) }));
  return scored.sort((a, b) => b.sc - a.sc || a.i - b.i).slice(0, n).sort((a, b) => a.i - b.i).map(o => o.x).join(" ");
}
function firstSentences(arr, n) { return sentences(arr.join(" ")).slice(0, n).join(" ").trim(); }
function sampleSize(a) {
  const t = absText(a);
  let m = t.match(/\b[nN]\s*=\s*([\d,]{2,})/); if (m) return m[1];
  m = t.match(/\b([\d,]{2,})\s+(?:consecutive\s+|eligible\s+|adult\s+)?(patients|participants|women|men|children|adults|cases|subjects|studies|trials|articles|records|procedures)/i);
  return m ? m[1] + " " + m[2].toLowerCase() : "not stated in abstract";
}
function designOf(a) {
  const t = absText(a).toLowerCase();
  let d = [];
  if (a.study_type && a.study_type !== "Article") d.push(a.study_type);
  const pat = [["randomi[sz]ed", "randomised"], ["propensity", "propensity matched"], ["retrospective", "retrospective"], ["prospective", "prospective"], ["cross-sectional", "cross-sectional"], ["case series", "case series"], ["cohort", "cohort"], ["case-control", "case-control"], ["multicent(er|re)", "multicentre"], ["meta-analysis", "meta-analysis"], ["systematic review", "systematic review"], ["delphi", "Delphi"], ["registry|database", "registry/database"]];
  pat.forEach(([p, n]) => { if (new RegExp(p).test(t) && !d.map(x => x.toLowerCase()).includes(n)) d.push(n); });
  return d.length ? d.join(", ") : "not stated";
}
function summaryHTML(a) {
  const s = structure(a);
  const row = (l, arr, n) => arr.length ? `<li><b>${l}:</b> ${esc(firstSentences(arr, n))}</li>` : "";
  const body = row("Background", s.background, 2) + row("Methods", s.methods, 2) + (s.results.length ? `<li><b>Results:</b> ${esc(bestResults(s.results, 3))}</li>` : "") + row("Conclusion", s.conclusion, 2);
  return `<h2>Quick summary</h2><div class="box"><b>No-AI summary.</b> Built only from this paper's abstract, section by section. It adds nothing that is not in the abstract.</div>
  <ul>${body || "<li>No abstract available to summarise.</li>"}</ul>
  <ul class="small muted"><li>Study design: ${esc(designOf(a))}</li><li>Sample: ${esc(sampleSize(a))}</li></ul>
  ${S.cfg.ai.endpoint ? '<div class="actions"><button data-ai="summary">Make AI summary</button></div><div class="ai-out"></div>' : ""}`;
}

/* ---------- optional AI (only if config ai.endpoint is set) ---------- */
function aiCount() { const d = new Date().toISOString().slice(0, 10); const c = LS.get("aiuse", { d, n: 0 }); return c.d === d ? c : { d, n: 0 }; }
function bindAI(root, papers) {
  $$("[data-ai]", root).forEach(b => b.onclick = async () => {
    const c = aiCount(); if (c.n >= S.cfg.ai.daily_cap_per_user) { toast("Daily AI limit reached. The no-AI summary above still works."); return; }
    b.disabled = true; const out = $(".ai-out", root); out.innerHTML = '<p class="muted">Asking the AI…</p>';
    try {
      const r = await fetch(S.cfg.ai.endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task: b.dataset.ai, papers: papers.map(p => ({ pmid: p.pmid, title: p.title, abstract: absText(p), journal: p.journal, date: p.date })) }) });
      if (!r.ok) throw new Error("AI service returned " + r.status);
      const j = await r.json(); c.n++; LS.set("aiuse", c);
      out.innerHTML = `<div class="box"><b>AI generated. Check against the abstract.</b><p>${esc(j.text).replace(/\n/g, "<br>")}</p></div>`;
    } catch (e) { out.innerHTML = `<div class="box warn">AI is unavailable (${esc(e.message)}). The no-AI summary above is still correct.</div>`; }
    b.disabled = false;
  });
}

/* ---------- compare ---------- */
async function comparePage() {
  const items = Basket.get("compare");
  if (items.length < 2) {
    view(`<h1>Compare papers</h1><p class="lead">Pick 2 or 3 papers with the "+ Compare" button on any paper. You will get a side-by-side table here.</p>
      <p class="muted">${items.length} selected.</p>${items.length ? '<div id="sel"></div>' : ""}<p><a class="btn pri" href="#/">Browse papers</a></p>`, "compare");
    if (items.length) { const a = await getArticle(items[0].key, items[0].pmid); $("#sel").innerHTML = `<div class="card"><b>${esc(a.title)}</b> <button data-rm="${a.pmid}">Remove</button></div>`; $("#sel").onclick = e => { const r = e.target.dataset.rm; if (r) { Basket.toggle("compare", r); comparePage(); } }; }
    return;
  }
  const arts = (await Promise.all(items.map(i => getArticle(i.key, i.pmid)))).filter(Boolean);
  const rows = [
    ["Paper", a => `<a href="#/a/${esc(items.find(i => i.pmid === a.pmid).key)}/${a.pmid}">${esc(a.title)}</a>`],
    ["Journal", a => esc(a.journal)],
    ["Date", a => fdate(a.date)],
    ["Evidence label (PubMed)", a => esc(a.study_type) + (a.ev === "s" ? " \u2605" : "")],
    ["Design (from abstract)", a => esc(designOf(a))],
    ["Sample size", a => esc(sampleSize(a))],
    ["Access", a => a.fulltext_ok ? "Open licence (" + esc(a.license.toUpperCase()) + "), full text on this site" : a.oa ? "Free to read, no open licence" : "Subscription"],
    ["Key result", a => esc(bestResults(structure(a).results, 2) || "not stated in abstract")],
    ["Conclusion", a => esc(firstSentences(structure(a).conclusion, 2) || "not stated in abstract")],
    ["Source", a => `<a target="_blank" rel="noopener" href="https://pubmed.ncbi.nlm.nih.gov/${a.pmid}/">PubMed ${a.pmid}</a>`]
  ];
  view(`<h1>Compare ${arts.length} papers</h1><div class="box">Built from PubMed abstracts only. Full text is not used. Check the original papers before relying on any number.</div>
  <div class="scroll"><table class="cmp"><tbody>${rows.map(([l, f]) => `<tr><th>${l}</th>${arts.map(a => `<td>${f(a)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
  <div class="actions"><button id="c-diff" class="pri">Highlight differences</button><button id="c-copy">Copy as text</button><button id="c-csv">Download CSV</button><button id="c-print">Print</button><button id="c-clear">Clear selection</button></div>
  <div id="diff"></div>`, "compare");
  const textRows = () => rows.map(([l, f]) => [l, ...arts.map(a => f(a).replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">"))]);
  $("#c-diff").onclick = () => {
    const pts = [];
    const ds = arts.map(designOf); if (new Set(ds).size > 1) pts.push("Design differs: " + ds.map((d, i) => `paper ${i + 1} is ${d}`).join("; ") + ".");
    const ss = arts.map(sampleSize); pts.push("Sample size: " + ss.map((d, i) => `paper ${i + 1} ${d}`).join("; ") + ".");
    const ys = arts.map(a => (a.date || "").slice(0, 4)); if (new Set(ys).size > 1) pts.push("Published in different years: " + ys.join(", ") + ".");
    const jn = new Set(arts.map(a => a.journal)); if (jn.size > 1) pts.push("Different journals, so different peer review and readership.");
    const acc = arts.map(a => a.fulltext_ok); if (acc.some(x => x) && acc.some(x => !x)) pts.push("Some papers have open full text on this site and some do not. A comparison from abstracts alone may miss detail.");
    pts.push("This list is rule-based, from the abstracts. It does not judge which paper is better.");
    $("#diff").innerHTML = `<h2>Differences</h2><div class="box"><ul>${pts.map(p => "<li>" + esc(p) + "</li>").join("")}</ul></div>` + (S.cfg.ai.endpoint ? '<div class="actions"><button data-ai="compare">Explain differences with AI</button></div><div class="ai-out"></div>' : "");
    bindAI($("#diff"), arts);
  };
  $("#c-copy").onclick = async () => { const t = textRows().map(r => r.join("\n  ")).join("\n\n"); try { await navigator.clipboard.writeText(t); toast("Copied"); } catch (e) { prompt("Copy:", t); } };
  $("#c-csv").onclick = () => download("comparison.csv", textRows().map(r => r.map(c => '"' + c.replace(/"/g, '""') + '"').join(",")).join("\n"), "text/csv");
  $("#c-print").onclick = () => window.print();
  $("#c-clear").onclick = () => { Basket.clear("compare"); comparePage(); };
}

/* ---------- slides ---------- */
const STYLES = { "journal-club": "Journal club", "lecture": "Short teaching lecture", "evidence": "Evidence summary (several papers)" };
const LENGTHS = { short: 5, standard: 8, long: 12 };
function appraisalPrompts(a) {
  const t = a.study_type;
  if (t === "RCT") return ["Was allocation random and concealed?", "Were groups similar at baseline? Was follow-up complete?", "Was the primary outcome clinically relevant?", "Does the trial population match my patients?"];
  if (/review|meta/i.test(t)) return ["Was the search comprehensive and reproducible?", "How was study quality assessed?", "How heterogeneous were the studies?", "Is the pooled result applicable to my practice?"];
  return ["Is the sample representative, and how were patients selected?", "What confounders could explain the result?", "Is the outcome measured objectively?", "Would this change what I do on Monday?"];
}
function buildOutline(arts, style, length, title) {
  const slides = [];
  const cite = a => `${authorsShort(a.authors, 2)} ${(a.journal_abbr || a.journal)} ${(a.date || "").slice(0, 4)}. PMID ${a.pmid}`;
  slides.push({ title: title || (arts.length === 1 ? arts[0].title : "Evidence review: " + arts.length + " papers"), bullets: arts.map(a => cite(a)), kind: "title" });
  if (style === "evidence" || arts.length > 1) {
    slides.push({ title: "Papers reviewed", bullets: arts.map(a => `${a.title} (${a.journal_abbr || a.journal}, ${(a.date || "").slice(0, 4)}; ${designOf(a)}; ${sampleSize(a)})`) });
    slides.push({ title: "Key results", bullets: arts.map(a => `${authorsShort(a.authors, 1)} ${(a.date || "").slice(0, 4)}: ${bestResults(structure(a).results, 1) || "results not stated in abstract"}`) });
    slides.push({ title: "Conclusions of the authors", bullets: arts.map(a => `${authorsShort(a.authors, 1)} ${(a.date || "").slice(0, 4)}: ${firstSentences(structure(a).conclusion, 1) || "conclusion not stated in abstract"}`) });
    slides.push({ title: "Limits of this summary", bullets: ["Made from PubMed abstracts only.", "Check each original paper before changing practice.", "Study types differ: " + [...new Set(arts.map(designOf))].join("; ")] });
  } else {
    const a = arts[0], s = structure(a);
    const add = (t, arr, n) => { if (arr.length) slides.push({ title: t, bullets: sentences(arr.join(" ")).slice(0, n).map(x => x.trim()) }); };
    add("Background and aim", s.background, 3);
    add("Methods", s.methods, 4);
    slides.push({ title: "Design and sample", bullets: ["Design: " + designOf(a), "Sample: " + sampleSize(a), "Journal: " + a.journal + ", " + fdate(a.date)] });
    add("Results", s.results, 5);
    add("Conclusions", s.conclusion, 3);
    if (style === "journal-club") slides.push({ title: "Critical appraisal questions", bullets: appraisalPrompts(a) });
    else slides.push({ title: "Take-home points", bullets: [firstSentences(s.conclusion, 1) || firstSentences(s.results, 1) || "See the paper.", "Discuss how this applies to your own practice."] });
  }
  const max = LENGTHS[length];
  const refs = { title: "References and sources", bullets: arts.map(a => citation(a)).concat(["Source: PubMed abstracts. Licence of full texts: not used."]), kind: "refs" };
  let body = slides.slice(0, Math.max(1, max - 1));
  if (body.length < slides.length && !body.includes(slides[slides.length - 1])) { /* keep refs last */ }
  return body.concat([refs]);
}
async function slidesPage() {
  const items = Basket.get("slides");
  const st = LS.get("slideprefs", { style: "journal-club", length: "standard", name: "", title: "" });
  if (!items.length) { view(`<h1>Slides generator</h1><p class="lead">Add one or more papers with the "+ Slides" button, then build a .pptx file here. It is made in your browser from PubMed abstracts, with citations on the last slide.</p><p><a class="btn pri" href="#/">Browse papers</a></p>`, "slides"); return; }
  const arts = (await Promise.all(items.map(i => getArticle(i.key, i.pmid)))).filter(Boolean);
  view(`<h1>Slides generator</h1><div class="box">Slides are built from the <b>abstracts only</b> (labelled on the slides). Each slide is editable below before you download. Nothing is invented: the text comes from the abstract.</div>
  <h3>Papers (${arts.length})</h3>${arts.map(a => `<div class="card row"><div style="flex:1">${esc(a.title)}<div class="meta">${esc(a.journal_abbr)} · ${fdate(a.date)}</div></div><button data-rm="${a.pmid}">Remove</button></div>`).join("")}
  <div class="filters"><label>Style <select id="s-style">${Object.entries(STYLES).map(([k, v]) => `<option value="${k}" ${st.style === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
  <label>Length <select id="s-len">${Object.entries(LENGTHS).map(([k, v]) => `<option value="${k}" ${st.length === k ? "selected" : ""}>${k} (up to ${v} slides)</option>`).join("")}</select></label>
  <label>Deck title <input type="text" id="s-title" value="${esc(st.title)}" placeholder="optional"></label>
  <label>Presenter <input type="text" id="s-name" value="${esc(st.name)}" placeholder="optional"></label></div>
  <div class="actions"><button id="s-build" class="pri">Preview outline</button><button id="s-dl" disabled>Download .pptx</button><button id="s-clear">Clear papers</button></div>
  <div id="outline"></div>`, "slides");
  $("#main").onclick = e => { const r = e.target.dataset.rm; if (r) { Basket.toggle("slides", r); slidesPage(); } };
  let slides = [];
  const build = () => {
    const prefs = { style: $("#s-style").value, length: $("#s-len").value, name: $("#s-name").value, title: $("#s-title").value }; LS.set("slideprefs", prefs);
    slides = buildOutline(arts, prefs.style, prefs.length, prefs.title);
    $("#outline").innerHTML = "<h2>Outline (" + slides.length + " slides)</h2>" + slides.map((s, i) => `<div class="slide-prev"><div class="meta">Slide ${i + 1}</div><input type="text" data-t="${i}" value="${esc(s.title)}"><textarea data-b="${i}">${esc(s.bullets.join("\n"))}</textarea></div>`).join("");
    $("#s-dl").disabled = false;
  };
  $("#s-build").onclick = build;
  $("#s-clear").onclick = () => { Basket.clear("slides"); slidesPage(); };
  $("#s-dl").onclick = async () => {
    $$("[data-t]").forEach(i => slides[+i.dataset.t].title = i.value); $$("[data-b]").forEach(i => slides[+i.dataset.b].bullets = i.value.split("\n").map(x => x.trim()).filter(Boolean));
    try { const name = await makePptx(slides, arts, $("#s-name").value); toast("Downloaded " + name); } catch (e) { toast("Could not build the file: " + e.message); console.error(e); }
  };
  build();
}
async function makePptx(slides, arts, presenter) {
  if (typeof PptxGenJS === "undefined") throw new Error("slide library not loaded");
  const p = new PptxGenJS(); p.layout = "LAYOUT_WIDE"; p.title = slides[0].title; p.author = presenter || S.cfg.name;
  const NAVY = (S.cfg.theme.navy || "#14274a").replace("#", ""), TEAL = (S.cfg.theme.teal || "#2a7f8e").replace("#", ""), BG = (S.cfg.theme.background || "#faf8f4").replace("#", "");
  const foot = "Source: PubMed abstracts. " + S.cfg.name + ". Educational use, not medical advice.";
  slides.forEach((s, i) => {
    const sl = p.addSlide(); sl.background = { color: i === 0 ? NAVY : BG };
    if (i === 0) {
      sl.addText(s.title, { x: 0.7, y: 1.3, w: 11.9, h: 2.2, fontFace: "Georgia", fontSize: 34, bold: true, color: "FFFFFF", valign: "top" });
      sl.addShape(p.ShapeType.rect, { x: 0.7, y: 3.6, w: 1.4, h: 0.06, fill: { color: TEAL }, line: { color: TEAL } });
      sl.addText(s.bullets.join("\n"), { x: 0.7, y: 3.9, w: 11.9, h: 2.2, fontFace: "Calibri", fontSize: 15, color: "D8DEE9", valign: "top" });
      if (presenter) sl.addText("Presented by " + presenter, { x: 0.7, y: 6.4, w: 8, h: 0.4, fontFace: "Calibri", fontSize: 14, color: "FFFFFF" });
    } else {
      sl.addText(s.title, { x: 0.6, y: 0.35, w: 12.1, h: 0.9, fontFace: "Georgia", fontSize: 28, bold: true, color: NAVY, valign: "top" });
      sl.addShape(p.ShapeType.rect, { x: 0.6, y: 1.25, w: 1.0, h: 0.05, fill: { color: TEAL }, line: { color: TEAL } });
      const small = s.kind === "refs" || s.bullets.join("").length > 700;
      sl.addText(s.bullets.map(b => ({ text: b, options: { bullet: s.kind !== "refs" ? true : false, breakLine: true, paraSpaceAfter: 8 } })), { x: 0.6, y: 1.5, w: 12.1, h: 5.0, fontFace: "Calibri", fontSize: small ? 12 : 20, color: "1B2433", valign: "top", fit: "shrink" });
    }
    sl.addText(foot, { x: 0.6, y: 7.0, w: 12.1, h: 0.3, fontFace: "Calibri", fontSize: 9, color: i === 0 ? "AEB8C8" : "5F6B7D" });
    sl.addNotes(i === 0 ? "Title slide." : "Text taken from the PubMed abstract. Check the original paper.");
  });
  const name = (arts.length === 1 ? "pmid-" + arts[0].pmid : "evidence-review-" + arts.length + "-papers") + ".pptx";
  await p.writeFile({ fileName: name });
  return name;
}

/* ---------- search ---------- */
function searchPage(params) {
  const q = (params.get("q") || "").trim();
  view(`<h1>Search</h1><form id="sf" class="row"><input type="text" id="sq" value="${esc(q)}" placeholder="Title, journal, author or topic" style="flex:1;min-width:220px"><button class="pri" type="submit">Search</button></form>
   <div class="filters"><label class="chk"><input type="checkbox" id="s-oa"> Open access only</label>
   <select id="s-ev" aria-label="Evidence level"><option value="">All evidence levels</option><option value="s">&#9733; Strongest designs only</option><option value="sg">Strongest + guidelines</option><option value="m">Trials and observational</option></select>
   <select id="s-spec"><option value="">All specialties</option>${S.index.specialties.map(s => `<option value="${s.id}">${esc(s.short)}</option>`).join("")}</select>
   <span class="muted small" id="s-count"></span></div><div id="res"></div><p><button id="s-more" hidden>Show more</button></p>
   <p class="muted small">Search covers titles, authors, journals and subject headings of all papers on this site. Abstract text is not searched.</p>`, "search");
  const run = () => {
    const toks = $("#sq").value.toLowerCase().split(/\s+/).filter(Boolean);
    let l = S.search.filter(e => { const hay = (e.t + " " + e.j + " " + e.a.join(" ") + " " + e.m.join(" ") + " " + e.st).toLowerCase(); return toks.every(t => hay.includes(t)); });
    if ($("#s-oa").checked) l = l.filter(e => e.oa);
    { const v = $("#s-ev").value; if (v) l = l.filter(e => v === "sg" ? (e.ev === "s" || e.ev === "g") : e.ev === v); }
    if ($("#s-spec").value) l = l.filter(e => e.s.includes($("#s-spec").value));
    let n = 0; const P = 20; $("#res").innerHTML = "";
    const more = () => { const nx = l.slice(n, n + P); n += nx.length; $("#res").insertAdjacentHTML("beforeend", nx.map(cardHTML).join("")); $("#s-more").hidden = n >= l.length; };
    $("#s-count").textContent = l.length + " papers"; $("#s-more").onclick = more; more();
    if (!l.length) $("#res").innerHTML = '<p class="muted pad">No matches. Try fewer words.</p>';
  };
  $("#sf").onsubmit = e => { e.preventDefault(); history.replaceState(null, "", "#/search?q=" + encodeURIComponent($("#sq").value)); run(); };
  $("#s-oa").onchange = run; $("#s-ev").onchange = run; $("#s-spec").onchange = run;
  bindCards($("#main")); run();
}

/* ---------- library ---------- */
async function libraryPage() {
  const recs = (await DB.all().catch(() => [])).sort((a, b) => b.savedAt - a.savedAt);
  let est = ""; try { const e = await navigator.storage.estimate(); est = `Storage used by this site: ${(e.usage / 1048576).toFixed(1)} MB of about ${(e.quota / 1048576).toFixed(0)} MB available.`; } catch (e) { }
  view(`<h1>Offline library</h1><p class="lead">Papers saved on this device. They open without internet.</p>
  <p class="muted small">${esc(est)} ${navigator.onLine ? "You are online." : "<b>You are offline.</b>"}</p>
  ${recs.length ? `<div class="actions"><button id="l-export">Export all as text file</button><button id="l-clear">Remove all</button></div>` : ""}
  <div id="lib">${recs.length ? recs.map(r => `<div class="card" data-pmid="${r.pmid}"><div class="meta">${esc(r.article.journal_abbr)} · ${fdate(r.article.date)} · saved ${new Date(r.savedAt).toLocaleDateString()}</div>
   <h3><a href="#/a/${esc(r.key)}/${r.pmid}">${esc(r.article.title)}</a></h3><div class="tags">${tagsHTML(r.article)}${r.fulltext ? '<span class="tag oa">Full text saved</span>' : ""}</div>
   <div class="actions"><a class="btn" href="#/a/${esc(r.key)}/${r.pmid}">Open</a><button data-dl="${r.pmid}">Download .txt</button><button data-rm="${r.pmid}">Remove</button></div></div>`).join("") : '<p class="muted pad">Nothing saved yet. Use "Save offline" on any paper.</p>'}</div>`, "library");
  const toText = r => `${r.article.title}\n${citation(r.article)}\n\n${(r.article.abstract || []).map(p => (p.label ? p.label + ": " : "") + p.text).join("\n")}\n` + (r.fulltext ? `\nFULL TEXT (licence ${r.fulltext.license}, source ${r.fulltext.source})\n` + r.fulltext.blocks.map(b => b.x).join("\n\n") : "");
  $("#lib").onclick = async e => { const rm = e.target.dataset.rm, dl = e.target.dataset.dl; if (rm) { await DB.del(rm); badges(); libraryPage(); } if (dl) { const r = recs.find(x => x.pmid === dl); download("pmid-" + dl + ".txt", toText(r)); } };
  if ($("#l-export")) $("#l-export").onclick = () => download("surgifeed-library.txt", recs.map(toText).join("\n\n----------\n\n"));
  if ($("#l-clear")) $("#l-clear").onclick = async () => { if (!confirm("Remove all saved papers?")) return; for (const r of recs) await DB.del(r.pmid); badges(); libraryPage(); };
}

function aboutPage() {
  const c = S.cfg;
  view(`<h1>About ${esc(c.name)}</h1>${c.about.map(p => `<p>${esc(p)}</p>`).join("")}
  <h2>Who runs it</h2><p>${esc(c.owner_name)}.${c.contact_email ? ` Contact: <a href="mailto:${esc(c.contact_email)}">${esc(c.contact_email)}</a>.` : ""}</p>
  <h2>Funding and conflicts of interest</h2><p>${esc(c.funding)}</p>
  <h2>Data and sources</h2><ul><li>Papers and abstracts: <a href="https://pubmed.ncbi.nlm.nih.gov/" target="_blank" rel="noopener">PubMed</a> (NCBI E-utilities).</li><li>Open access status and licence: <a href="https://europepmc.org" target="_blank" rel="noopener">Europe PMC</a>. Open licence full text: <a href="https://pmc.ncbi.nlm.nih.gov/" target="_blank" rel="noopener">PubMed Central</a>.</li><li>Last data update: ${esc(fupdated(S.index.updated))}.</li><li>${S.index.papers_total} papers from ${S.index.specialties.reduce((a, s) => a + s.journals, 0)} journal lists.</li></ul>
  <h2>Important</h2><p>${esc(c.disclaimer)}</p>
  <p class="muted small">Source code and how to edit this site: <a href="${esc(c.repo_url)}" target="_blank" rel="noopener">${esc(c.repo_url)}</a></p>`, "about");
}
function notFound() { view('<h1>Page not found</h1><p><a href="#/">Go home</a></p>', "home"); }


/* ---------- accounts and notifications ---------- */
async function startAccounts() {
  try {
    await import("./account.js?v=5");
    SFAcct.isRead = pm => { const r = SFAcct.readingList().find(x => x.pmid === String(pm)); return !!r && r.status === "read"; };
    SFAcct.on(() => { newCount(); if (/^#\/account/.test(location.hash)) accountPage(); });
    $$("#nav-acct, .acct-m").forEach(x => x.hidden = false);
    await Promise.race([SFAcct.init(S.cfg.firebase), new Promise(r => setTimeout(r, 6000))]);
  } catch (e) { console.warn("accounts unavailable", e); }
  newCount();
}
function maxDate() { return S.search.reduce((m, e) => e.d > m ? e.d : m, ""); }
function newPapers() {
  const fol = follows() || []; if (!fol.length) return [];
  const seen = window.SFAcct ? SFAcct.lastSeen() : LS.get("lastSeen", 0);
  if (!seen) return [];
  return S.search.filter(e => e.ad && Date.parse(e.ad) > seen && e.ad > "2001" && e.s.some(s => fol.includes(s)));
}
function newCount() {
  const list = newPapers(), n = list.length;
  const el = $("#b-new"); if (el) { el.hidden = !n; el.textContent = n; }
  const bn = $("#bell-n"); if (bn) { bn.hidden = !n; bn.textContent = n > 99 ? "99+" : n; }
  const b = $("#bell"); if (b) b.setAttribute("aria-label", n ? n + " new papers" : "Notifications");
  renderBell(list);
}
function renderBell(list) {
  const p = $("#bpanel"); if (!p) return;
  const fol = follows() || [];
  let h = "<h4>" + (list.length ? list.length + " new paper" + (list.length > 1 ? "s" : "") + " in your topics" : "Notifications") + "</h4>";
  if (!fol.length) h += '<p class="muted small">Follow a specialty to get alerts here when new papers are published. Open a specialty and press Follow.</p><div class="bf"><a class="btn" href="#/">Choose specialties</a></div>';
  else if (!list.length) h += '<p class="muted small">You are all caught up. New papers in the specialties you follow will appear here.</p>';
  else h += list.slice(0, 10).map(e => `<a class="bi" href="#/a/${esc(e.k)}/${e.p}"><b>${esc(e.t)}</b><span>${esc(e.j)} · ${fdate(e.d)}</span></a>`).join("") + (list.length > 10 ? `<p class="muted small">and ${list.length - 10} more</p>` : "") + '<div class="bf"><button id="bell-seen">Mark all as seen</button></div>';
  p.innerHTML = h;
}
function bindBell() {
  const b = $("#bell"), p = $("#bpanel"); if (!b || b._b) return; b._b = true;
  const close = () => { p.hidden = true; b.setAttribute("aria-expanded", "false"); };
  b.onclick = e => { e.stopPropagation(); const open = p.hidden; p.hidden = !open; b.setAttribute("aria-expanded", String(open)); };
  p.onclick = async e => { e.stopPropagation(); if (e.target.closest("a.bi, a.btn")) close(); if (e.target.id === "bell-seen") { await markSeen(); close(); if (/^#\/account/.test(location.hash)) accountPage(); } };
  document.addEventListener("click", close); document.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
}
async function markSeen() { const t = Date.now(); LS.set("lastSeen", t); if (window.SFAcct) await SFAcct.setSeen(t); newCount(); }
async function accountPage() {
  if (!window.SFAcct) return view('<h1>Account</h1><p class="muted">Accounts are not available right now. Everything else works without signing in.</p>', "account");
  const A = SFAcct.A, u = A.user, fol = follows() || [];
  const specs = S.cfgSpecs.specialties.filter(sp => S.index.specialties.find(x => x.id === sp.id));
  if (!u) {
    // first visit: start the "since last visit" clock for guests too
    if (!LS.get("lastSeen", 0)) LS.set("lastSeen", Date.now());
    view(`<h1>Your account</h1><p class="lead">Sign in to keep your followed specialties and the papers you have read, and get an email when there is something new. Free. Without an account, everything still works and is kept on this device only.</p>
    ${A.error ? `<div class="box warn">${esc(A.error)}</div>` : ""}
    <div class="box"><div class="actions"><button class="pri" id="a-google">Continue with Google</button></div>
    <form id="a-form" class="row" style="margin-top:14px"><input id="a-email" type="email" required placeholder="Your email address" aria-label="Email address" style="flex:1;min-width:200px">
    <button type="submit">Email me a sign-in link</button></form><p class="muted small">No password to remember. The link signs you in on this device.</p></div>
    <p class="muted small">We store your email, the specialties you follow and the papers you read. Nothing else. You can delete the account and all its data at any time.</p>`, "account");
    $("#a-google").onclick = async () => { try { await SFAcct.google(); } catch (e) { toast("Sign-in cancelled or failed"); } };
    $("#a-form").onsubmit = async e => { e.preventDefault(); try { await SFAcct.emailLink($("#a-email").value.trim()); $("#a-form").innerHTML = "<p><b>Check your inbox.</b> We sent a sign-in link to " + esc($("#a-email").value) + ". Open it on this device.</p>"; } catch (er) { toast("Could not send the link: " + er.code); } };
    return;
  }
  const nw = newPapers(), rl = SFAcct.readingList();
  view(`<h1>Your account</h1><p class="muted">Signed in as <b>${esc(u.email || "")}</b>. <button id="a-out">Sign out</button></p>
  <h2>Preferences</h2><div class="box"><p class="small muted">Followed specialties are used on your home page and for notifications.</p>
  ${specs.map(sp => `<label class="chk"><input type="checkbox" data-sp="${sp.id}" ${fol.includes(sp.id) ? "checked" : ""}> ${esc(sp.name)}</label>`).join("<br>")}
  ${S.cfg.features.emailDigest ? `<p><label class="chk"><input type="checkbox" id="a-mail" ${A.doc.notifyEmail !== false ? "checked" : ""}> Email me when there are new papers in these specialties (only when there is something new)</label></p>` : '<p class="muted small">You will see a number on the Account link when there are new papers in these specialties since your last visit.</p>'}</div>
  <h2>New since your last visit</h2>
  ${nw.length ? `<div>${nw.slice(0, 15).map(cardHTML).join("")}</div><p><button id="a-seen">Mark all as seen</button></p>` : '<p class="muted">Nothing new in the specialties you follow.</p>'}
  <h2>Papers you have read</h2><div id="a-rl">
  ${rl.length ? rl.map(r => `<div class="card"><div class="meta">${esc(r.journal)} · ${fdate(r.date)} · ${esc(r.status)}</div><h3><a href="#/a/${esc(r.key)}/${r.pmid}">${esc(r.title)}</a></h3>
   <div class="actions"><button data-st="${r.pmid}" data-to="${r.status === "read" ? "unread" : "read"}">Mark ${r.status === "read" ? "unread" : "read"}</button><button data-rm="${r.pmid}">Remove</button></div></div>`).join("") : '<p class="muted">Papers you open appear here, on every device you sign in on.</p>'}</div>
  <h2>Delete account</h2><p class="muted small">Removes your email, preferences and reading list for good.</p><button id="a-del">Delete my account and data</button>`, "account");
  bindCards($("#main"));
  $("#a-out").onclick = () => SFAcct.out();
  $$("[data-sp]").forEach(c => c.onchange = async () => { const l = $$("[data-sp]").filter(x => x.checked).map(x => x.dataset.sp); LS.set("follow", l); await SFAcct.setFollows(l); newCount(); toast("Saved"); });
  if ($("#a-mail")) $("#a-mail").onchange = async e => { await SFAcct.setNotify(e.target.checked); toast(e.target.checked ? "Email notifications on" : "Email notifications off"); };
  if ($("#a-seen")) $("#a-seen").onclick = async () => { await markSeen(); accountPage(); };
  $("#a-rl").onclick = async e => { const t = e.target; if (t.dataset.rm) { await SFAcct.unmark(t.dataset.rm); } if (t.dataset.st) { const r = SFAcct.readingList().find(x => x.pmid === t.dataset.st); if (r) await SFAcct.mark({ pmid: r.pmid, title: r.title, journal_abbr: r.journal, date: r.date }, r.key, t.dataset.to); } };
  $("#a-del").onclick = async () => { if (!confirm("Delete your account and all its data?")) return; try { await SFAcct.del(); toast("Account deleted"); location.hash = "#/"; } catch (e) { toast("Please sign in again, then retry (security requirement)."); } };
}

/* ---------- weekly top 5 ---------- */
async function weeklyPage(params) {
  let wi; try { wi = await getJSON("data/weekly/index.json"); } catch (e) { return view('<h1>Weekly top 5</h1><p class="muted">The first weekly list has not been published yet. It is built automatically once a week.</p>', "weekly"); }
  const ids = Object.keys(wi.specialties);
  const sid = ids.includes(params.get("s")) ? params.get("s") : ((follows() || []).find(x => ids.includes(x)) || ids[0]);
  const info = wi.specialties[sid], week = info.weeks.includes(params.get("w")) ? params.get("w") : info.week;
  const doc = await getJSON(`data/weekly/${sid}/${week}.json`);
  const base = `data/weekly/${sid}/${week}`;
  view(`<h1>Weekly top 5</h1><p class="lead">The five strongest new papers in your specialty, for study or journal club. Built automatically every week.</p>
  <div class="chips">${ids.map(i => `<a class="chip ${i === sid ? "on" : ""}" href="#/weekly?s=${i}">${esc(wi.specialties[i].name)}</a>`).join("")}</div>
  <h2>${esc(doc.name)} · week ${esc(doc.week.slice(-2))} <span class="muted small">(${esc(doc.range)})</span></h2>
  <div class="actions"><a class="btn pri" id="w-pdf" href="${base}.pdf" download="SurgiFeed-top5-${esc(sid)}-${esc(week)}.pdf">Download PDF</a><button id="w-ppt">Download slides (.pptx)</button>
  ${info.weeks.length > 1 ? `<select id="w-week" aria-label="Past weeks">${info.weeks.slice().reverse().map(w => `<option value="${w}" ${w === week ? "selected" : ""}>${w === info.week ? "This week (" + w + ")" : w}</option>`).join("")}</select>` : ""}</div>
  <p class="muted small">How these were picked: papers of the last ${doc.window_days} days (${doc.candidates} in this specialty), ranked by study design as tagged by PubMed (meta-analysis, systematic review, RCT, guideline, trial, observational...), then open access, then newest. A strong design does not guarantee a good study. Appraise before you apply.</p>
  <div id="wk">${doc.papers.map((p, i) => `<article class="card"><div class="meta">${i + 1} · ${esc(p.journal)} · ${fdate(p.date)}</div>
   <h3><a href="#/a/${esc(p.key)}/${p.pmid}">${esc(p.title)}</a></h3><div class="meta">${esc(authorsShort(p.authors))}</div>
   <div class="tags">${evTag({ st: p.study_type, ev: p.ev })}${p.oa ? '<span class="tag oa">Open access</span>' : '<span class="tag">Abstract only</span>'}</div>
   ${p.results ? `<p class="small"><b>Results (abstract):</b> ${esc(p.results)}</p>` : ""}${p.conclusion ? `<p class="small"><b>Conclusion (abstract):</b> ${esc(p.conclusion)}</p>` : ""}
   <details><summary class="small">Journal club questions</summary><ul class="small">${p.questions.map(q => `<li>${esc(q)}</li>`).join("")}</ul></details>
   <div class="actions"><a class="btn" href="#/a/${esc(p.key)}/${p.pmid}">Open</a><a class="btn" target="_blank" rel="noopener" href="${esc(p.url)}">PubMed</a></div></article>`).join("")}</div>`, "weekly");
  if ($("#w-week")) $("#w-week").onchange = e => { location.hash = `#/weekly?s=${sid}&w=${e.target.value}`; };
  $("#w-ppt").onclick = async () => {
    try {
      toast("Building slides…");
      const arts = (await Promise.all(doc.papers.map(p => getArticle(p.key, p.pmid)))).filter(Boolean);
      const slides = buildOutline(arts, "evidence", "standard", `Weekly top 5: ${doc.name}, week ${doc.week.slice(-2)}`);
      const name = await makePptx(slides, arts, ""); toast("Downloaded " + name);
    } catch (e) { toast("Could not build the slides: " + e.message); console.error(e); }
  };
}

/* ---------- router ---------- */
async function route() {
  const h = location.hash.replace(/^#/, "") || "/";
  const [path, qs] = h.split("?"); const params = new URLSearchParams(qs || "");
  const p = path.split("/").filter(Boolean);
  try {
    if (!p.length) homePage();
    else if (p[0] === "s") { await ensureSpec(p[1]); specPage(p[1], params); }
    else if (p[0] === "j") { S.curKey = p[1]; for (const id of Object.keys(S.specData)) { } if (params.get("s")) await ensureSpec(params.get("s")); await journalPage(p[1], params); }
    else if (p[0] === "a") { S.curKey = p[1]; await articlePage(p[1], p[2]); }
    else if (p[0] === "search") searchPage(params);
    else if (p[0] === "compare") await comparePage();
    else if (p[0] === "slides") await slidesPage();
    else if (p[0] === "library") await libraryPage();
    else if (p[0] === "weekly") await weeklyPage(params);
    else if (p[0] === "account") await accountPage();
    else if (p[0] === "about") aboutPage();
    else notFound();
  } catch (e) { console.error(e); view(`<h1>Something went wrong</h1><p class="muted">${esc(e.message)}</p><p><a href="#/">Go home</a></p>`, "home"); }
}
async function ensureSpec(id) { if (!S.specData[id]) { try { S.specData[id] = await getJSON("data/s/" + id + ".json"); } catch (e) { } } }

/* ---------- boot ---------- */
async function boot() {
  try {
    [S.cfg, S.cfgSpecs] = await Promise.all([getJSON("config/site.json"), getJSON("config/specialties.json")]);
    const t = S.cfg.theme || {}; const r = document.documentElement.style;
    const map = { navy: "--navy", teal: "--teal", background: "--bg", text: "--text", muted: "--muted", hairline: "--hair" };
    Object.keys(map).forEach(k => t[k] && r.setProperty(map[k], t[k]));
    $("#brand-name").textContent = S.cfg.name; $("#foot-disc").textContent = S.cfg.disclaimer;
    [S.index, S.search] = await Promise.all([getJSON("data/index.json"), getJSON("data/search.json")]);
    S.specData = {};
    await Promise.all(S.index.specialties.map(s => ensureSpec(s.id)));
    $("#foot-updated").textContent = "Data last updated " + fupdated(S.index.updated) + ". Source: PubMed.";
    $("#top-search").onsubmit = e => { e.preventDefault(); location.hash = "#/search?q=" + encodeURIComponent($("#q").value); };
    window.addEventListener("hashchange", route);
    if (!LS.get("lastSeen", 0)) LS.set("lastSeen", Date.now());
    bindBell();
    if (S.cfg.features.accounts && S.cfg.firebase) await startAccounts();
    newCount(); badges(); await route();
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => { });
  } catch (e) {
    console.error(e);
    $("#main").innerHTML = '<h1>Could not load</h1><p class="muted">The site data could not be loaded. If you are offline, open your <a href="#/library">saved library</a>.</p>';
    if (!S.cfg) { return; }
    window.addEventListener("hashchange", route);
  }
}
window.SF = { S, structure, designOf, sampleSize, buildOutline, makePptx, fetchFullText, citation };
boot();
})();
