import "./styles.css";
import {
  downloadGed,
  downloadPath,
  loadFromDirectoryHandle,
  loadFromFileList,
  loadFromZipFile,
  loadStandaloneFile
} from "./archive.js";
import { loadDirectoryHandle, saveDirectoryHandle } from "./idb.js";
import { renderMarkdown } from "./markdown.js";
import {
  branchClass,
  esc,
  fmtBytes,
  initials,
  lifespan,
  safeHttpUrl,
  titleInitials,
  yearOf
} from "./util.js";

const app = document.getElementById("app");
const LS_KEY = "ftv.hideLiving";

const state = {
  archive: null,
  hideLiving: false,
  loading: false,
  error: "",
  lastHandle: null,
  dir: { q: "", branch: "All", gen: "All", status: "All", living: "All", bio: false, media: false, view: "grid", sort: "tree" },
  tree: { focus: "", mode: "ancestors", gens: 4, collapsed: {}, scale: 1, x: 24, y: 24 },
  history: [],
  currentPerson: null
};

try { state.hideLiving = localStorage.getItem(LS_KEY) === "1"; } catch { /* ignore */ }

const lb = { list: [], idx: 0, zoom: false, el: null, kind: "image" };
let modalEl = null;

function D() { return state.archive.data; }
function peopleMap() { return state.archive.personMap(); }
function familyMap() { return state.archive.familyMap(); }
function person(id) { return peopleMap().get(id) || null; }

function isHidden(p) { return !!(p && state.hideLiving && p.living); }
function dispName(p) { return !p ? "" : (isHidden(p) ? "Living person" : p.name); }

function portrait(p) {
  if (!p || isHidden(p) || state.archive.standalone) return null;
  const imgs = (p.files || []).filter((f) => f.kind === "image");
  return imgs.find((f) => /portrait/i.test(f.name)) ||
    imgs.find((f) => /gravestone/i.test(f.name)) ||
    imgs[0] || null;
}

function avatarHtml(p, cls) {
  const ph = portrait(p);
  if (ph) {
    return '<span class="avatar ' + (cls || "") + '"><img loading="lazy" data-media="' + esc(ph.path) + '" alt=""></span>';
  }
  return '<span class="avatar ' + (cls || "") + '">' + esc(isHidden(p) ? "•" : initials(p && p.name)) + "</span>";
}

function statusTag(p) {
  const s = (p.status || "Unknown").toLowerCase();
  return '<span class="tag ' + esc(s) + '">' + esc(p.status || "Unknown") + "</span>";
}

function personCard(p, opts) {
  opts = opts || {};
  if (!p) return "";
  const hidden = isHidden(p);
  const meta = [lifespan(p), hidden ? "" : p.relation].filter(Boolean).join(" · ");
  let tags = "";
  tags = '<div class="tags">' + (hidden ? '<span class="tag living">Living · hidden</span>' : statusTag(p)) +
    (!opts.compact && p.hasBiography && !hidden ? '<span class="tag bio">Biography</span>' : "") +
    (!opts.compact && p.mediaCount && !hidden ? '<span class="tag">' + p.mediaCount + " media</span>" : "") + "</div>";
  return '<button type="button" class="pcard ' + branchClass(p.branch) + (opts.focus ? " focus" : "") + (hidden ? " hidden-card" : "") +
    '" data-person="' + esc(p.id) + '" title="' + esc(dispName(p)) + '">' +
    avatarHtml(p) + '<span class="txt"><span class="nm">' + esc(dispName(p)) + "</span>" +
    '<span class="meta">' + esc(p.id + (meta ? " · " + meta : "")) + "</span>" + tags + "</span></button>";
}

function parseHash() {
  const h = location.hash.replace(/^#\/?/, "");
  const parts = h.split("/").filter(Boolean).map(decodeURIComponent);
  return { view: parts[0] || "home", arg: parts[1] || "", extra: parts[2] || "" };
}

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function searchBlob(p) {
  if (p._blob && p._blobHide === state.hideLiving) return p._blob;
  let parts;
  if (isHidden(p)) parts = [p.id, "living"];
  else {
    parts = [p.id, p.name, p.surname, p.relation, p.birth, p.death, p.burial, p.occupation, p.military, p.branch,
      p.generation, p.status, p.bioHighlight, p.fagNote, p.recordNote, p.biography, p.sources,
      Object.keys(p.texts || {}).map((k) => p.texts[k]).join("\n"),
      (p.files || []).map((f) => f.label + " " + f.name).join(" ")];
  }
  p._blob = parts.join(" \n ").toLowerCase();
  p._blobHide = state.hideLiving;
  return p._blob;
}

function matches(p, q) {
  if (!q) return true;
  const blob = searchBlob(p);
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((term) => blob.indexOf(term) !== -1);
}

function snippet(p, q) {
  if (!q || isHidden(p)) return "";
  const term = q.toLowerCase().split(/\s+/)[0];
  const src = [p.biography, p.sources, p.recordNote, p.bioHighlight].filter(Boolean).join("\n");
  const i = src.toLowerCase().indexOf(term);
  if (i < 0) return "";
  const a = Math.max(0, i - 60);
  const b = Math.min(src.length, i + term.length + 90);
  const s = (a > 0 ? "…" : "") + src.slice(a, b).replace(/[#*>]/g, "") + (b < src.length ? "…" : "");
  const re = new RegExp("(" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "ig");
  return '<div class="snippet">' + esc(s).replace(re, "<mark>$1</mark>") + "</div>";
}

function uniqueBranches() {
  const seen = [];
  for (const p of D().people) {
    const b = p.branch || "Unlinked";
    if (!seen.includes(b)) seen.push(b);
  }
  return seen;
}

function genOptions() {
  const seen = [];
  for (const p of D().people) {
    if (p.generation && !seen.includes(p.generation)) seen.push(p.generation);
  }
  return seen.sort((a, b) => {
    const na = /(?:Gen(?:eration)?\s*)(\d+)/i.exec(a);
    const nb = /(?:Gen(?:eration)?\s*)(\d+)/i.exec(b);
    return (na ? +na[1] : 99) - (nb ? +nb[1] : 99) || a.localeCompare(b);
  });
}

function countsBy(keyFn) {
  const map = new Map();
  for (const p of D().people) {
    const k = keyFn(p) || "Unspecified";
    map.set(k, (map.get(k) || 0) + 1);
  }
  return [...map.entries()];
}

function viewWelcome() {
  const canReconnect = !!state.lastHandle;
  const folderApi = typeof window.showDirectoryPicker === "function";
  return '<div class="welcome">' +
    '<div class="welcome-hero"><section class="welcome-card">' +
    '<div class="welcome-kicker">Local archive viewer</div>' +
    "<h1>Family Tree Archive Viewer</h1>" +
    '<p class="lead">Open a FamilyTree folder or ZIP from this device and browse people, biographies, photographs, and records. The archive title, branches, and root people are read from the files you choose.</p>' +
    '<div class="privacy-note"><b>Your files stay on this device.</b> Folders, ZIP archives, biographies, and photos are read only in this browser. Nothing is uploaded, and this site has no analytics or account system.</div>' +
    '<div class="load-grid">' +
    '<div class="load-card"><h2>Open folder</h2><p>' +
    (folderApi
      ? "Choose the FamilyTree folder. Chrome and Edge can remember it for a one-click reconnect next time."
      : "This browser uses a folder picker fallback. On iPhone and iPad, a ZIP is usually more reliable.") +
    '</p><button type="button" class="btn" data-open="folder">Open FamilyTree Folder</button>' +
    (canReconnect ? '<button type="button" class="btn secondary" data-open="reconnect">Reconnect Last Folder</button>' : "") +
    "</div>" +
    '<div class="load-card"><h2>Open ZIP</h2><p>Best for iPad, iPhone Files, Proton Drive, and iCloud Drive. Large archives are read lazily so photos load only when you open them.</p>' +
    '<button type="button" class="btn" data-open="zip">Open FamilyTree ZIP</button></div>' +
    '<div class="load-card"><h2>Open data file</h2><p>Quickly browse the tree from a standalone <code>data.js</code> or <code>manifest.json</code> without photographs.</p>' +
    '<button type="button" class="btn secondary" data-open="data">Open data.js or manifest.json</button></div>' +
    "</div>" +
    '<div class="status-line' + (state.error ? " error" : "") + '" id="loadStatus">' + esc(state.error || (state.loading ? "Reading archive…" : "")) + "</div>" +
    '<input class="file-input" id="folderFallback" type="file" webkitdirectory multiple />' +
    '<input class="file-input" id="zipInput" type="file" accept=".zip,application/zip" />' +
    '<input class="file-input" id="dataInput" type="file" accept=".js,.json,application/json,text/javascript" />' +
    "</section></div>" +
    '<div class="welcome-help"><h2>How to open an archive</h2>' +
    "<p>On a Mac, use Open FamilyTree Folder, or drop a ZIP exported from cloud storage. On iPad and iPhone, save the FamilyTree ZIP in Files, then use Open FamilyTree ZIP. Proton Drive and iCloud Drive both work once the ZIP is available in Files or Downloads.</p>" +
    "<p>The viewer looks for <code>site/data.js</code> first. If that file is missing, it reads <code>manifest.json</code> plus each person folder’s <code>biography.md</code> and <code>sources.md</code>.</p>" +
    "</div></div>";
}

function shell(content, route) {
  const data = D();
  const nav = [["home", "Home"], ["tree", "Tree"], ["directory", "Directory"], ["timeline", "Timeline"], ["about", "About"]];
  const livingCount = data.stats.living || 0;
  return '<header class="topbar"><div class="topbar-inner">' +
    '<a class="brand" href="#/home"><span class="crest">' + esc(titleInitials(data.title)) + "</span><span><h1>" + esc(data.title) +
    '</h1><span class="sub">' + esc(data.subtitle || "Local family archive") + "</span></span></a>" +
    '<nav class="nav">' + nav.map((n) =>
      '<button type="button" data-nav="#/' + n[0] + '" class="' + (route.view === n[0] || (n[0] === "home" && route.view === "person") ? "active" : "") + '">' + n[1] + "</button>"
    ).join("") + "</nav>" +
    '<div class="topsearch"><span class="ico">⌕</span><input type="search" id="topq" placeholder="Find a person…" autocomplete="off"><div id="topsuggest"></div></div>' +
    '<label class="privacy' + (state.hideLiving ? " on" : "") + '" title="Hide names and details of people presumed to be living"><input type="checkbox" id="privacyToggle"' + (state.hideLiving ? " checked" : "") + "> Hide living people</label>" +
    '<div class="source-pill"><span class="meta" title="' + esc(state.archive.sourceName) + '">' + esc(state.archive.sourceName) +
    " · " + state.archive.mediaCount + " media</span>" +
    '<button type="button" data-switch="1">Switch Archive</button>' +
    '<button type="button" data-close="1">Close Archive</button></div>' +
    "</div></header>" +
    "<main>" + (state.hideLiving ? '<div class="privacy-banner">Privacy mode is on: the ' + livingCount + " people presumed to be living are shown as “Living person”, and their details are hidden.</div>" : "") +
    content + "</main>" +
    '<footer class="footer">' + esc(data.title) + " · " + data.stats.people + " people · " + data.stats.biographies +
    " biographies · " + data.stats.images + " images · archive date " + esc(data.generated || "unknown") +
    " · files stay in this browser</footer>";
}

function viewHome() {
  const data = D();
  const s = data.stats;
  const bios = data.people.filter((p) => p.hasBiography);
  const startIds = [data.rootId, data.spouseRootId].filter((id, i, arr) => id && arr.indexOf(id) === i && person(id));
  const branches = countsBy((p) => p.branch || "Unlinked");
  const gens = countsBy((p) => p.generation || "Unspecified");
  return '<section class="hero"><div><h2>' + esc(data.title) + "</h2>" +
    "<p>" + esc(data.subtitle || "Browse this local archive. Open a person to read biographies, follow family links, and view photographs and documents.") + "</p>" +
    '<div class="actions"><a class="btn" href="#/tree/' + esc(data.rootId) + '">Open the family tree</a><a class="btn secondary" href="#/directory">Browse the directory</a></div></div>' +
    '<div class="stats"><div class="stat"><b>' + s.people + '</b><span>People</span></div><div class="stat"><b>' + s.biographies + '</b><span>Biographies</span></div>' +
    '<div class="stat"><b>' + s.images + '</b><span>Photos &amp; records</span></div><div class="stat"><b>' + s.linkedFiles + '</b><span>Linked files</span></div></div></section>' +
    '<h3 class="section-title">Start with</h3><div class="cards">' +
    (startIds.length ? startIds.map((id) => personCard(person(id))).join("") : '<p class="muted">No root person is recorded in this archive.</p>') + "</div>" +
    '<h3 class="section-title">Branches &amp; generations</h3><div class="break-grid">' +
    '<section class="panel"><h3>Branches</h3>' + branches.map(([k, n]) => '<div class="break-row"><span>' + esc(k) + "</span><b>" + n + "</b></div>").join("") + "</section>" +
    '<section class="panel"><h3>Generations</h3>' + gens.map(([k, n]) => '<div class="break-row"><span>' + esc(k) + "</span><b>" + n + "</b></div>").join("") + "</section></div>" +
    '<h3 class="section-title">Biographies <span class="muted small">(' + bios.length + ")</span></h3><div class=\"cards\">" +
    (bios.length ? bios.map((p) => personCard(p)).join("") : '<p class="muted">No biographies are recorded yet.</p>') + "</div>";
}

function genLabel(n) {
  return ["Focus person", "Parents", "Grandparents", "Great-grandparents", "2× great-grandparents", "3× great-grandparents", "4× great-grandparents", "5× great-grandparents", "6× great-grandparents"][n] || (n + " generations back");
}

function parentSlots(id) {
  const p = person(id);
  if (!p) return [null, null];
  const f = p.familyAsChild ? familyMap().get(p.familyAsChild) : null;
  if (!f) return [null, null];
  return [f.husband, f.wife];
}

function viewTree(route) {
  const data = D();
  if (route.arg && person(route.arg)) state.tree.focus = route.arg;
  if (!state.tree.focus || !person(state.tree.focus)) state.tree.focus = data.rootId;
  if (route.extra && /^(ancestors|descendants|family)$/.test(route.extra)) state.tree.mode = route.extra;
  const t = state.tree;
  const fp = person(t.focus);
  const rootBtns = [];
  if (data.rootId && person(data.rootId)) rootBtns.push('<button type="button" class="btn secondary small" data-focus="' + esc(data.rootId) + '">Root person</button>');
  if (data.spouseRootId && person(data.spouseRootId)) rootBtns.push('<button type="button" class="btn secondary small" data-focus="' + esc(data.spouseRootId) + '">Spouse root</button>');
  let html = '<div class="toolbar"><h2>Family Tree</h2>' +
    '<div class="seg">' + [["ancestors", "Ancestors"], ["descendants", "Descendants"], ["family", "Immediate family"]].map((m) =>
      '<button type="button" data-mode="' + m[0] + '" class="' + (t.mode === m[0] ? "active" : "") + '">' + m[1] + "</button>"
    ).join("") + "</div>" +
    '<label class="small muted">Focus: <select id="focusSel">' + data.people.slice().sort((a, b) => a.name.localeCompare(b.name)).map((p) =>
      '<option value="' + esc(p.id) + '"' + (p.id === t.focus ? " selected" : "") + ">" + esc(dispName(p)) + " (" + esc(p.id) + ")</option>"
    ).join("") + "</select></label>" +
    (t.mode === "ancestors" ? '<label class="small muted">Generations: <select id="genSel">' + [2, 3, 4, 5, 6, 7, 8].map((g) =>
      '<option value="' + g + '"' + (g === t.gens ? " selected" : "") + ">" + g + "</option>"
    ).join("") + "</select></label>" : "") +
    rootBtns.join("") +
    '<a class="btn secondary small" href="#/person/' + esc(t.focus) + '">Open profile</a></div>';

  let inner = "";
  if (t.mode === "ancestors") {
    const cols = [];
    let level = [t.focus];
    for (let g = 0; g < t.gens; g++) {
      cols.push(level);
      const next = [];
      level.forEach((id) => { const ps = id ? parentSlots(id) : [null, null]; next.push(ps[0], ps[1]); });
      if (next.every((x) => !x)) break;
      level = next;
    }
    inner = '<div class="pedigree">' + cols.map((col, ci) =>
      '<div class="ped-col"><h4>' + esc(genLabel(ci)) + "</h4>" + col.map((id) => {
        if (!id || !person(id)) return '<div class="ped-slot empty"><div class="ghost">Unknown</div></div>';
        return '<div class="ped-slot">' + personCard(person(id), { focus: ci === 0, compact: true }) + "</div>";
      }).join("") + "</div>"
    ).join("") + "</div>";
  } else if (t.mode === "descendants") {
    inner = '<div class="desc-tree"><ul>' + descNode(t.focus, true) + "</ul></div>";
  } else {
    inner = immediateFamily(fp);
  }

  html += '<div class="tree-viewport" id="treeViewport"><div class="tree-stage" id="treeStage">' + inner + "</div>" +
    '<div class="tree-controls"><button type="button" data-zoom="in" aria-label="Zoom in">+</button>' +
    '<button type="button" data-zoom="out" aria-label="Zoom out">−</button>' +
    '<button type="button" data-zoom="reset" aria-label="Reset view">⟲</button></div></div>';
  html += '<div class="legend">' + uniqueBranches().map((b) =>
    '<span><i class="' + branchClass(b) + '" style="background:currentColor"></i>' + esc(b) + "</span>"
  ).join("") +
    "<span>Proven / Likely / Unknown badges appear on each person. Drag to pan, scroll or pinch to zoom. Click a person to open their profile.</span></div>";
  return html;
}

function descNode(id, isRoot) {
  const p = person(id);
  if (!p) return "";
  const collapsed = state.tree.collapsed[id] && !isRoot;
  const spouses = p.spouses.map((sid) => '<span class="spouse"><span class="amp">&amp;</span>' + personCard(person(sid), { compact: true }) + "</span>").join("");
  const kids = p.children;
  const toggle = kids.length ? '<button type="button" class="more-btn" data-collapse="' + esc(id) + '">' + (collapsed ? "▸ show " + kids.length + " child" + (kids.length > 1 ? "ren" : "") : "▾ hide children") + "</button>" : "";
  let html = '<li><div class="desc-node">' + personCard(p, { focus: isRoot }) + spouses + toggle + "</div>";
  if (kids.length && !collapsed) html += "<ul>" + kids.map((k) => descNode(k, false)).join("") + "</ul>";
  return html + "</li>";
}

function immediateFamily(p) {
  function group(title, ids) {
    return '<div class="panel"><h3>' + title + ' <span class="count">' + ids.length + '</span></h3><div class="cards">' +
      (ids.length ? ids.map((i) => personCard(person(i))).join("") : '<span class="muted small">None recorded</span>') + "</div></div>";
  }
  const gp = [];
  p.parents.forEach((pid) => parentSlots(pid).forEach((g) => { if (g) gp.push(g); }));
  return group("Grandparents", gp) + group("Parents", p.parents) +
    '<div class="panel" style="border-color:var(--gold)"><h3>' + esc(dispName(p)) + " &amp; spouse" + (p.spouses.length > 1 ? "s" : "") + '</h3><div class="cards">' +
    personCard(p, { focus: true }) + p.spouses.map((i) => personCard(person(i))).join("") + "</div></div>" +
    group("Siblings", p.siblings) + group("Children", p.children);
}

function viewDirectory() {
  const d = state.dir;
  const data = D();
  function pills(label, key, opts) {
    return '<div class="pillgroup"><span class="lbl">' + label + "</span>" + opts.map((o) => {
      const val = typeof o === "string" ? o : o[0];
      const txt = typeof o === "string" ? o : o[1];
      return '<button type="button" class="pill' + (d[key] === val ? " active" : "") + '" data-filter="' + key + '" data-value="' + esc(val) + '">' + esc(txt) + "</button>";
    }).join("") + "</div>";
  }
  const htmlStart = '<div class="filters"><div class="searchrow"><input type="search" id="dirq" placeholder="Search names, surnames, places, occupations, military service, biographies…" value="' + esc(d.q) + '" autocomplete="off">' +
    '<select id="dirsort"><option value="tree"' + (d.sort === "tree" ? " selected" : "") + '>Order: family tree</option><option value="name"' + (d.sort === "name" ? " selected" : "") + '>Order: name</option><option value="birth"' + (d.sort === "birth" ? " selected" : "") + '>Order: birth year</option></select>' +
    '<div class="seg"><button type="button" data-dirview="grid" class="' + (d.view === "grid" ? "active" : "") + '">Cards</button><button type="button" data-dirview="list" class="' + (d.view === "list" ? "active" : "") + '">List</button></div></div>' +
    pills("Branch", "branch", ["All"].concat(uniqueBranches())) +
    pills("Generation", "gen", ["All"].concat(genOptions())) +
    pills("Proof", "status", ["All", "Proven", "Likely", "Unknown"]) +
    pills("Life", "living", ["All", ["living", "Living"], ["deceased", "Deceased"]]) +
    '<div class="pillgroup"><span class="lbl">Content</span><button type="button" class="pill' + (d.bio ? " active" : "") + '" data-toggle="bio">Has biography</button>' +
    '<button type="button" class="pill' + (d.media ? " active" : "") + '" data-toggle="media">Has media / docs</button>' +
    '<button type="button" class="pill" data-clear="1" style="margin-left:auto">Clear filters</button></div></div>';

  const res = data.people.filter((p) => {
    if (d.branch !== "All" && (p.branch || "Unlinked") !== d.branch) return false;
    if (d.gen !== "All" && p.generation !== d.gen) return false;
    if (d.status !== "All" && p.status !== d.status) return false;
    if (d.living === "living" && !p.living) return false;
    if (d.living === "deceased" && p.living) return false;
    if (d.bio && !p.hasBiography) return false;
    if (d.media && !p.hasMedia) return false;
    return matches(p, d.q);
  });
  if (d.sort === "name") res.sort((a, b) => (a.surname + " " + a.name).localeCompare(b.surname + " " + b.name));
  if (d.sort === "birth") res.sort((a, b) => (yearOf(a.birth) || "9999").localeCompare(yearOf(b.birth) || "9999"));
  let html = htmlStart + '<div class="result-count">' + res.length + " of " + data.people.length + " people</div>";
  if (!res.length) html += '<p class="muted">No people match these filters.</p>';
  if (d.view === "grid") {
    html += '<div class="dir-grid">' + res.map((p) => personCard(p).replace(/<\/button>$/, snippet(p, d.q) + "</button>")).join("") + "</div>";
  } else {
    html += '<table class="dir-list"><thead><tr><th>ID</th><th>Name</th><th>Born</th><th>Died</th><th>Relation</th><th>Branch</th><th>Status</th><th>Files</th></tr></thead><tbody>' +
      res.map((p) => {
        const h = isHidden(p);
        return '<tr class="row" data-person="' + esc(p.id) + '"><td>' + esc(p.id) + "</td><td>" + esc(dispName(p)) + "</td><td>" + esc(h ? "" : p.birth) + "</td><td>" + esc(h ? "" : (p.death || (p.living ? "Living" : ""))) + "</td><td>" + esc(h ? "" : p.relation) + "</td><td>" + esc(p.branch) + "</td><td>" + esc(p.status) + "</td><td>" + (h ? "" : p.files.length) + "</td></tr>";
      }).join("") + "</tbody></table>";
  }
  return html;
}

function relGroup(title, ids) {
  return '<div class="relgroup"><h4>' + title + (ids.length ? " (" + ids.length + ")" : "") + "</h4>" +
    (ids.length ? ids.map((i) => personCard(person(i), { compact: true })).join("") : '<div class="none">None recorded</div>') + "</div>";
}

function fileByPath(p, path) {
  const files = (p.files || []).slice();
  if (p.folder) {
    if (p.biography) files.push({ path: (p.folder + "/biography.md"), name: "biography.md", kind: "markdown" });
    if (p.sources) files.push({ path: (p.folder + "/sources.md"), name: "sources.md", kind: "markdown" });
  }
  const want = String(path || "").replace(/^\.\//, "");
  return files.find((f) => String(f.path).replace(/^\.\//, "") === want || f.path === path) || null;
}

function viewPerson(route) {
  const p = person(route.arg);
  if (!p) return '<p>Person not found. <a href="#/directory">Back to directory</a></p>';
  if (state.history[state.history.length - 1] !== p.id) state.history.push(p.id);
  const hidden = isHidden(p);
  const ph = portrait(p);
  let html = '<div class="crumbs"><button type="button" data-back="1">‹ Back</button> · <a href="#/directory">Directory</a> · <a href="#/tree/' + esc(p.id) + '">Tree</a></div>';
  html += '<section class="profile-head ' + branchClass(p.branch) + '">' +
    (ph ? '<span data-open-image="' + esc(ph.path) + '">' + avatarHtml(p, "lg") + "</span>" : avatarHtml(p, "lg")) +
    '<div class="who"><h2>' + esc(dispName(p)) + "</h2>" +
    '<div class="rel">' + esc(hidden ? "Details hidden by privacy mode" : (p.relation || "")) + "</div>" +
    '<div class="badges"><span class="tag">' + esc(p.id) + "</span>" + statusTag(p) +
    (p.branch ? '<span class="tag">' + esc(p.branch) + "</span>" : "") +
    (p.generation ? '<span class="tag">' + esc(p.generation) + "</span>" : "") +
    (p.living ? '<span class="tag living">Presumed living</span>' : "") +
    (p.hasBiography && !hidden ? '<span class="tag bio">Biography</span>' : "") + "</div>" +
    '<div class="actions"><a class="btn" href="#/tree/' + esc(p.id) + '/ancestors">Focus tree here</a><a class="btn secondary" href="#/tree/' + esc(p.id) + '/descendants">Descendants</a>' +
    (p.folder && !hidden ? '<span class="btn secondary" style="cursor:default">Folder ' + esc(p.folder) + "</span>" : "") + "</div></div></section>";

  if (hidden) {
    html += '<div class="panel" style="margin-top:18px"><p>This person is presumed to be living, and “Hide living people” is turned on, so their details are hidden. Family links are shown below.</p></div>';
  }
  html += '<div class="profile-grid"><div class="main-col">';
  html += '<section class="panel"><h3>Vital facts</h3><dl class="facts">';
  const fact = (k, v) => { if (v) html += "<dt>" + k + "</dt><dd>" + v + "</dd>"; };
  if (!hidden) {
    fact("Born", esc(p.birth));
    fact("Died", esc(p.death) || (p.living ? "Living" : ""));
    fact("Buried", esc(p.burial));
    fact("Occupation", esc(p.occupation));
    fact("Military", esc(p.military));
    fact("Relation", esc(p.relation));
  }
  fact("Generation", esc(p.generation));
  fact("Branch", esc(p.branch));
  fact("Proof status", esc(p.status));
  const fag = safeHttpUrl(p.fagUrl);
  if (fag && !hidden) fact("Find a Grave", '<a href="' + esc(fag) + '" target="_blank" rel="noopener noreferrer">Memorial ' + esc(p.fagId || "") + "</a>");
  html += "</dl>";
  if (!hidden && p.bioHighlight) html += '<div class="note"><b>Highlight:</b> ' + esc(p.bioHighlight) + "</div>";
  if (!hidden && p.fagNote) html += '<div class="note"><b>Find a Grave note:</b> ' + esc(p.fagNote) + "</div>";
  if (!hidden && p.recordNote) html += '<div class="note"><b>Record note:</b> ' + esc(p.recordNote) + "</div>";
  const fam = p.familyAsChild ? familyMap().get(p.familyAsChild) : null;
  if (fam && fam.note) html += '<div class="note">' + esc(fam.note) + "</div>";
  html += "</section>";

  if (!hidden) {
    if (p.biography) html += '<section class="panel"><h3>Biography</h3><div class="md">' + renderMarkdown(p.biography, p) + "</div></section>";
    html += galleryHtml(p);
    html += sourcesHtml(p);
  }
  html += '</div><aside class="side-col"><section class="panel"><h3>Family</h3>' +
    relGroup("Parents", p.parents) + relGroup("Spouses", p.spouses) + relGroup("Siblings", p.siblings) + relGroup("Children", p.children) +
    "</section></aside></div>";
  return html;
}

const GROUP_ORDER = ["Memorial photos", "Family records", "Newspaper & document images", "PDF documents", "Saved web pages", "Transcripts & notes", "Memorial metadata", "Other files", "Find a Grave photos", "FamilySearch records"];

function galleryHtml(p) {
  const files = (p.files || []).slice();
  if (p.sources && p.folder) files.push({ path: p.folder + "/sources.md", name: "sources.md", kind: "markdown", group: "Transcripts & notes", label: "Sources & notes", bytes: null });
  if (state.archive.standalone) {
    return '<section class="panel"><h3>Photos &amp; documents</h3><p class="muted">This data file was opened without the archive folder or ZIP, so photographs and documents are not available. Open the full FamilyTree folder or ZIP to view media.</p></section>';
  }
  if (!files.length) {
    return '<section class="panel"><h3>Photos &amp; documents</h3><p class="muted">No photos or documents are archived for this person.</p></section>';
  }
  const groups = {};
  files.forEach((f) => { (groups[f.group || "Other files"] = groups[f.group || "Other files"] || []).push(f); });
  let html = '<section class="panel"><h3>Photos &amp; documents <span class="count">' + files.length + "</span></h3>";
  const seen = new Set();
  const order = GROUP_ORDER.concat(Object.keys(groups));
  order.forEach((g) => {
    if (seen.has(g) || !groups[g]) return;
    seen.add(g);
    const arr = groups[g];
    html += '<div class="gal-group"><h4>' + esc(g) + " (" + arr.length + ")</h4>";
    const imgs = arr.filter((f) => f.kind === "image");
    if (imgs.length) {
      html += '<div class="thumbs">' + imgs.map((f) =>
        '<button type="button" class="thumb" data-open-image="' + esc(f.path) + '"><span class="imgbox"><img loading="lazy" data-media="' + esc(f.path) + '" alt="' + esc(f.label) + '"></span><span class="cap">' + esc(f.label) + "</span></button>"
      ).join("") + "</div>";
    }
    const docs = arr.filter((f) => f.kind !== "image");
    if (docs.length) {
      html += '<ul class="doclist">' + docs.map((f) => {
        const icon = '<span class="ficon ' + esc(f.kind) + '">' + esc(f.kind === "markdown" ? "MD" : f.kind === "text" ? "TXT" : f.kind === "json" ? "JSON" : String(f.kind || "").toUpperCase()) + "</span>";
        const link = '<button type="button" class="link" data-open-doc="' + esc(f.path) + '">' + esc(f.label || f.name) + "</button>";
        return "<li>" + icon + "<span>" + link + '<div class="muted small">' + esc(f.name) + "</div></span>" + '<span class="sz">' + fmtBytes(f.bytes) + "</span></li>";
      }).join("") + "</ul>";
    }
    html += "</div>";
  });
  return html + "</section>";
}

function sourcesHtml(p) {
  const items = [];
  const fag = safeHttpUrl(p.fagUrl);
  if (fag) items.push("Find a Grave memorial " + esc(p.fagId || "") + ': <a href="' + esc(fag) + '" target="_blank" rel="noopener noreferrer">' + esc(fag) + "</a>");
  const urls = {};
  [p.biography, p.sources, p.recordNote, p.fagNote].concat(Object.keys(p.texts || {}).map((k) => p.texts[k])).forEach((t) => {
    (String(t || "").match(/https?:\/\/[^\s<>"')\]]+/g) || []).forEach((u) => {
      u = u.replace(/[.,;:]+$/, "");
      if (u !== p.fagUrl) urls[u] = 1;
    });
  });
  Object.keys(urls).forEach((u) => {
    const safe = safeHttpUrl(u);
    if (safe) items.push('<a href="' + esc(safe) + '" target="_blank" rel="noopener noreferrer">' + esc(safe) + "</a>");
  });
  let html = '<section class="panel"><h3>Sources</h3>';
  if (p.sources) html += '<div class="md">' + renderMarkdown(p.sources, p) + "</div>";
  if (items.length) html += '<h4 class="small muted" style="text-transform:uppercase;letter-spacing:.08em;margin-top:12px">Referenced links</h4><ul class="srclist">' + items.map((i) => "<li>" + i + "</li>").join("") + "</ul>";
  const mem = (p.files || []).filter((f) => f.kind === "json" && f.meta);
  mem.forEach((f) => {
    const m = f.meta;
    const bits = [];
    if (m.memorialName) bits.push("<b>" + esc(m.memorialName) + "</b>");
    if (m.birthDate || m.birthPlace) bits.push("Born: " + esc([m.birthDate, m.birthPlace].filter(Boolean).join(", ")));
    if (m.deathDate || m.deathPlace) bits.push("Died: " + esc([m.deathDate, m.deathPlace].filter(Boolean).join(", ")));
    if (m.cemetery) bits.push("Cemetery: " + esc([m.cemetery, m.cemeteryLocation].filter(Boolean).join(", ")));
    if (m.inscription) bits.push("Inscription: “" + esc(m.inscription) + "”");
    html += '<div class="note">' + bits.join("<br>") + ' <button type="button" class="more-btn" data-open-doc="' + esc(f.path) + '">view metadata</button></div>';
  });
  if (!p.sources && !items.length && !mem.length) html += '<p class="muted">No sources recorded yet.</p>';
  return html + "</section>";
}

function viewTimeline() {
  const events = [];
  for (const p of D().people) {
    if (p.birth) events.push({ year: yearOf(p.birth) || "9999", date: p.birth, label: "Birth", person: p });
    if (p.death) events.push({ year: yearOf(p.death) || "9999", date: p.death, label: "Death", person: p });
  }
  for (const f of D().families) {
    if (!f.date) continue;
    const who = [f.husband, f.wife].filter(Boolean).map((id) => person(id)).filter(Boolean);
    events.push({
      year: yearOf(f.date) || "9999",
      date: f.date + (f.place ? ", " + f.place : ""),
      label: "Marriage",
      person: who[0] || null,
      extra: who.map((p) => dispName(p)).join(" & ")
    });
  }
  events.sort((a, b) => a.year.localeCompare(b.year) || String(a.date).localeCompare(String(b.date)));
  return '<section class="panel"><h3>Timeline</h3><p class="muted">Life events recorded in this archive, ordered by year.</p>' +
    (events.length ? '<ol class="timeline">' + events.map((e) =>
      "<li><div class=\"when\">" + esc(e.year === "9999" ? "Undated" : e.year) + "</div><div><b>" + esc(e.label) + "</b> · " +
      (e.person ? '<button type="button" data-person="' + esc(e.person.id) + '">' + esc(e.extra || dispName(e.person)) + "</button>" : esc(e.extra || "")) +
      '<div class="muted small">' + esc(isHidden(e.person) ? "Details hidden" : e.date) + "</div></div></li>"
    ).join("") + "</ol>" : '<p class="muted">No dated events are recorded.</p>') + "</section>";
}

function viewAbout() {
  const data = D();
  const s = data.stats;
  const de = data.deadEnds || [];
  return '<section class="panel"><h3>About this archive</h3><p>' + esc(data.title) +
    (data.generated ? " was generated on " + esc(data.generated) + "." : ".") +
    " It contains " + s.people + " people (" + s.personFolders + " with document folders), " + s.biographies +
    " biographies and " + s.linkedFiles + " linked files, including " + s.images + " images.</p>" +
    "<p>All photos and documents are read from the folder or ZIP you opened. Nothing is uploaded. Close the archive to clear the in-memory view and release image URLs.</p>" +
    '<h3 style="margin-top:18px">Proof status</h3><ul><li><b>Proven</b> — supported by records reviewed during research.</li><li><b>Likely</b> — supported but not fully confirmed.</li><li><b>Unknown</b> — not yet established.</li></ul>' +
    '<h3 style="margin-top:18px">Privacy</h3><p>Use <b>Hide living people</b> before showing the archive to others. Living people are then shown only as “Living person”.</p>' +
    '<h3 style="margin-top:18px">GEDCOM export</h3>' +
    (state.archive.gedPath
      ? '<p>A GEDCOM file was found in this archive.</p><button type="button" class="btn" data-ged="1">Download ' + esc(state.archive.gedPath.split("/").pop()) + "</button>"
      : '<p class="muted">No .ged file was found in the loaded folder or ZIP.</p>') +
    "</section>" +
    (de.length ? '<section class="panel"><h3>Research leads <span class="count">' + de.length + '</span></h3><table class="dir-list"><thead><tr><th>ID</th><th>Person · line</th><th>Still missing</th><th>Found so far</th><th>Parents lead</th></tr></thead><tbody>' +
      de.map((x) => '<tr class="row" data-person="' + esc(x.id) + '"><td>' + esc(x.id) + "</td><td>" + esc(x.name) + " · " + esc(x.line || "") + "</td><td>" + esc(x.missing || "") + "</td><td>" + esc(x.found || "") + "</td><td>" + esc(x.parentsFound || "") + "</td></tr>").join("") + "</tbody></table></section>" : "");
}

function render() {
  closeLightbox();
  if (modalEl) modalEl.style.display = "none";
  if (!state.archive) {
    app.innerHTML = viewWelcome();
    bindWelcome();
    document.title = "Family Tree Archive Viewer";
    return;
  }
  const route = parseHash();
  let content;
  state.currentPerson = null;
  if (route.view === "tree") content = viewTree(route);
  else if (route.view === "directory") content = viewDirectory();
  else if (route.view === "person") { content = viewPerson(route); state.currentPerson = person(route.arg); }
  else if (route.view === "timeline") content = viewTimeline();
  else if (route.view === "about") content = viewAbout();
  else content = viewHome();

  const keepDirQ = document.activeElement && document.activeElement.id === "dirq";
  const selStart = keepDirQ ? document.activeElement.selectionStart : null;
  app.innerHTML = shell(content, route);
  bind();
  hydrateMedia();
  if (route.view === "tree") bindPanZoom();
  if (state.currentPerson) {
    const keep = (state.currentPerson.files || []).map((f) => f.path);
    const ph = portrait(state.currentPerson);
    if (ph) keep.push(ph.path);
    state.archive.retainUrls(keep);
  }
  if (keepDirQ) {
    const q = document.getElementById("dirq");
    if (q) { q.focus(); try { q.setSelectionRange(selStart, selStart); } catch { /* ignore */ } }
  }
  document.title = (route.view === "person" && state.currentPerson ? dispName(state.currentPerson) + " · " : "") + D().title;
}

async function hydrateMedia() {
  if (!state.archive || state.archive.standalone) return;
  const imgs = [...app.querySelectorAll("img[data-media]")];
  const io = new IntersectionObserver((entries) => {
    entries.forEach(async (entry) => {
      if (!entry.isIntersecting) return;
      const img = entry.target;
      io.unobserve(img);
      const path = img.getAttribute("data-media");
      try {
        img.src = await state.archive.urlFor(path);
      } catch {
        img.replaceWith(Object.assign(document.createElement("span"), { textContent: "—" }));
      }
    });
  }, { rootMargin: "120px" });
  imgs.forEach((img) => io.observe(img));
}

function bindWelcome() {
  app.querySelectorAll("[data-open]").forEach((b) => {
    b.onclick = () => openChooser(b.getAttribute("data-open"));
  });
  const folderFallback = document.getElementById("folderFallback");
  const zipInput = document.getElementById("zipInput");
  const dataInput = document.getElementById("dataInput");
  if (folderFallback) folderFallback.onchange = () => {
    if (folderFallback.files && folderFallback.files.length) beginLoad(() => loadFromFileList(folderFallback.files));
  };
  if (zipInput) zipInput.onchange = () => {
    if (zipInput.files && zipInput.files[0]) beginLoad(() => loadFromZipFile(zipInput.files[0]));
  };
  if (dataInput) dataInput.onchange = () => {
    if (dataInput.files && dataInput.files[0]) beginLoad(() => loadStandaloneFile(dataInput.files[0]));
  };
}

async function openChooser(kind) {
  state.error = "";
  try {
    if (kind === "folder") {
      if (typeof window.showDirectoryPicker === "function") {
        const handle = await window.showDirectoryPicker({ mode: "read" });
        await saveDirectoryHandle(handle);
        state.lastHandle = handle;
        await beginLoad(() => loadFromDirectoryHandle(handle));
      } else {
        document.getElementById("folderFallback").click();
      }
      return;
    }
    if (kind === "reconnect") {
      const handle = state.lastHandle || await loadDirectoryHandle();
      if (!handle) throw new Error("No previous folder is stored in this browser.");
      const perm = await handle.requestPermission({ mode: "read" });
      if (perm !== "granted") throw new Error("Permission to read the last folder was not granted.");
      await beginLoad(() => loadFromDirectoryHandle(handle));
      return;
    }
    if (kind === "zip") document.getElementById("zipInput").click();
    if (kind === "data") document.getElementById("dataInput").click();
  } catch (err) {
    if (err && err.name === "AbortError") return;
    state.error = err.message || String(err);
    render();
  }
}

async function beginLoad(loader) {
  state.loading = true;
  state.error = "";
  render();
  try {
    const archive = await loader();
    if (state.archive) state.archive.close();
    state.archive = archive;
    state.tree.focus = archive.data.rootId || "";
    state.tree.scale = 1;
    state.tree.x = 24;
    state.tree.y = 24;
    state.history = [];
    state.dir = { q: "", branch: "All", gen: "All", status: "All", living: "All", bio: false, media: false, view: "grid", sort: "tree" };
    location.hash = "#/home";
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.loading = false;
    render();
  }
}

function closeArchive() {
  if (state.archive) state.archive.close();
  state.archive = null;
  state.currentPerson = null;
  state.history = [];
  location.hash = "";
  render();
}

function bind() {
  app.querySelectorAll("[data-nav]").forEach((b) => { b.onclick = () => go(b.getAttribute("data-nav")); });
  app.querySelectorAll("[data-person]").forEach((b) => {
    b.onclick = (e) => { e.stopPropagation(); go("#/person/" + b.getAttribute("data-person")); };
  });
  const sw = app.querySelector("[data-switch]");
  if (sw) sw.onclick = () => closeArchive();
  const cl = app.querySelector("[data-close]");
  if (cl) cl.onclick = () => closeArchive();
  const pt = document.getElementById("privacyToggle");
  if (pt) pt.onchange = () => {
    state.hideLiving = pt.checked;
    try { localStorage.setItem(LS_KEY, state.hideLiving ? "1" : "0"); } catch { /* ignore */ }
    render();
  };
  const back = app.querySelector("[data-back]");
  if (back) back.onclick = () => {
    state.history.pop();
    const prev = state.history.pop();
    if (prev) go("#/person/" + prev);
    else if (history.length > 1) history.back();
    else go("#/directory");
  };
  app.querySelectorAll("[data-mode]").forEach((b) => {
    b.onclick = () => { state.tree.mode = b.getAttribute("data-mode"); location.hash = "#/tree/" + state.tree.focus + "/" + state.tree.mode; render(); };
  });
  app.querySelectorAll("[data-focus]").forEach((b) => {
    b.onclick = () => { state.tree.focus = b.getAttribute("data-focus"); go("#/tree/" + state.tree.focus + "/" + state.tree.mode); };
  });
  const fs = document.getElementById("focusSel");
  if (fs) fs.onchange = () => { state.tree.focus = fs.value; go("#/tree/" + fs.value + "/" + state.tree.mode); };
  const gs = document.getElementById("genSel");
  if (gs) gs.onchange = () => { state.tree.gens = +gs.value; render(); };
  app.querySelectorAll("[data-collapse]").forEach((b) => {
    b.onclick = (e) => { e.stopPropagation(); const id = b.getAttribute("data-collapse"); state.tree.collapsed[id] = !state.tree.collapsed[id]; render(); };
  });
  const dq = document.getElementById("dirq");
  if (dq) dq.oninput = () => { state.dir.q = dq.value; render(); };
  const ds = document.getElementById("dirsort");
  if (ds) ds.onchange = () => { state.dir.sort = ds.value; render(); };
  app.querySelectorAll("[data-filter]").forEach((b) => {
    b.onclick = () => { state.dir[b.getAttribute("data-filter")] = b.getAttribute("data-value"); render(); };
  });
  app.querySelectorAll("[data-toggle]").forEach((b) => {
    b.onclick = () => { const k = b.getAttribute("data-toggle"); state.dir[k] = !state.dir[k]; render(); };
  });
  app.querySelectorAll("[data-dirview]").forEach((b) => {
    b.onclick = () => { state.dir.view = b.getAttribute("data-dirview"); render(); };
  });
  const clr = app.querySelector("[data-clear]");
  if (clr) clr.onclick = () => {
    state.dir.q = ""; state.dir.branch = "All"; state.dir.gen = "All"; state.dir.status = "All"; state.dir.living = "All"; state.dir.bio = false; state.dir.media = false; render();
  };
  const gedBtn = app.querySelector("[data-ged]");
  if (gedBtn) gedBtn.onclick = () => downloadGed(state.archive);
  const tq = document.getElementById("topq");
  const sg = document.getElementById("topsuggest");
  if (tq) {
    tq.oninput = () => {
      const q = tq.value.trim();
      if (!q) { sg.innerHTML = ""; return; }
      const res = D().people.filter((p) => {
        const hay = (p.id + " " + (isHidden(p) ? "living person" : p.name + " " + p.surname + " " + p.relation)).toLowerCase();
        return q.toLowerCase().split(/\s+/).every((t) => hay.indexOf(t) !== -1);
      }).slice(0, 8);
      sg.innerHTML = '<div class="suggest">' + (res.length ? res.map((p) =>
        '<button type="button" data-person="' + esc(p.id) + '">' + esc(dispName(p)) + '<div class="meta">' + esc(p.id + (isHidden(p) ? "" : " · " + (p.relation || ""))) + "</div></button>"
      ).join("") : '<button type="button" disabled>No matches</button>') +
        '<button type="button" data-fullsearch="1"><b>Search everything for “' + esc(q) + "”</b></button></div>";
      sg.querySelectorAll("[data-person]").forEach((b) => {
        b.onclick = () => { sg.innerHTML = ""; tq.value = ""; go("#/person/" + b.getAttribute("data-person")); };
      });
      const fsb = sg.querySelector("[data-fullsearch]");
      if (fsb) fsb.onclick = () => { state.dir.q = q; sg.innerHTML = ""; tq.value = ""; go("#/directory"); render(); };
    };
    tq.onkeydown = (e) => {
      if (e.key === "Enter") { state.dir.q = tq.value.trim(); tq.value = ""; sg.innerHTML = ""; go("#/directory"); render(); }
      if (e.key === "Escape") sg.innerHTML = "";
    };
  }
  app.querySelectorAll("[data-open-image]").forEach((b) => {
    b.onclick = (e) => { e.stopPropagation(); openLightbox(b.getAttribute("data-open-image")); };
  });
  app.querySelectorAll("[data-open-doc]").forEach((b) => {
    b.onclick = (e) => { e.stopPropagation(); openDocument(b.getAttribute("data-open-doc")); };
  });
  app.querySelectorAll("code[data-file]").forEach((c) => {
    c.onclick = () => {
      const path = c.getAttribute("data-file");
      const f = state.currentPerson ? fileByPath(state.currentPerson, path) : null;
      if (!f) return;
      if (f.kind === "image") openLightbox(path);
      else openDocument(path);
    };
  });
}

function applyTreeTransform() {
  const stage = document.getElementById("treeStage");
  if (!stage) return;
  stage.style.transform = "translate(" + state.tree.x + "px," + state.tree.y + "px) scale(" + state.tree.scale + ")";
}

function bindPanZoom() {
  const vp = document.getElementById("treeViewport");
  if (!vp) return;
  applyTreeTransform();
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let pinchDist = 0;
  const pointers = new Map();

  vp.onpointerdown = (e) => {
    if (e.target.closest("button,select,a")) return;
    vp.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragging = pointers.size === 1;
    lastX = e.clientX;
    lastY = e.clientY;
    vp.classList.add("dragging");
  };
  vp.onpointermove = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (pinchDist) {
        const next = Math.min(2.8, Math.max(0.35, state.tree.scale * (dist / pinchDist)));
        state.tree.scale = next;
        applyTreeTransform();
      }
      pinchDist = dist;
      dragging = false;
      return;
    }
    if (!dragging) return;
    state.tree.x += e.clientX - lastX;
    state.tree.y += e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    applyTreeTransform();
  };
  const end = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (!pointers.size) {
      dragging = false;
      vp.classList.remove("dragging");
    }
  };
  vp.onpointerup = end;
  vp.onpointercancel = end;
  vp.onwheel = (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    state.tree.scale = Math.min(2.8, Math.max(0.35, state.tree.scale * factor));
    applyTreeTransform();
  };
  vp.querySelectorAll("[data-zoom]").forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      const z = b.getAttribute("data-zoom");
      if (z === "in") state.tree.scale = Math.min(2.8, state.tree.scale * 1.15);
      if (z === "out") state.tree.scale = Math.max(0.35, state.tree.scale / 1.15);
      if (z === "reset") { state.tree.scale = 1; state.tree.x = 24; state.tree.y = 24; }
      applyTreeTransform();
    };
  });
}

async function openLightbox(path) {
  const p = state.currentPerson;
  let list = p ? (p.files || []).filter((f) => f.kind === "image") : [];
  if (!list.some((f) => f.path === path)) list = [{ path, label: path.split("/").pop(), kind: "image" }].concat(list);
  lb.list = list;
  lb.idx = Math.max(0, list.findIndex((f) => f.path === path));
  lb.zoom = false;
  lb.kind = "image";
  if (!lb.el) {
    lb.el = document.createElement("div");
    lb.el.className = "overlay";
    document.body.appendChild(lb.el);
  }
  lb.el.style.display = "flex";
  await drawLightbox();
}

async function drawLightbox() {
  const f = lb.list[lb.idx];
  let media = "";
  try {
    const url = await state.archive.urlFor(f.path);
    if (f.kind === "pdf") media = '<iframe title="' + esc(f.label || f.name || "PDF") + '" src="' + esc(url) + '"></iframe>';
    else if (f.kind === "image" || lb.kind === "image") media = '<img src="' + esc(url) + '" alt="' + esc(f.label || "") + '"' + (lb.zoom ? ' style="max-width:none;max-height:none"' : "") + ">";
    else media = "<pre>Preview unavailable</pre>";
    lb.el.innerHTML = '<div class="lb-top"><span class="title">' + esc(f.label || f.name || "") + (state.currentPerson ? ' <span class="cnt">· ' + esc(dispName(state.currentPerson)) + "</span>" : "") + "</span>" +
      '<span class="cnt">' + (lb.idx + 1) + " / " + lb.list.length + "</span>" +
      (f.kind === "image" || !f.kind ? '<button type="button" class="lb-btn" data-lb="zoom">' + (lb.zoom ? "Fit" : "Zoom") + "</button>" : "") +
      '<button type="button" class="lb-btn" data-lb="download">Download</button>' +
      '<button type="button" class="lb-btn" data-lb="close">✕ Close</button></div>' +
      '<div class="lb-stage"' + (lb.zoom ? ' style="overflow:auto;align-items:flex-start"' : "") + ">" +
      (lb.list.length > 1 ? '<button type="button" class="lb-btn lb-nav prev" data-lb="prev" aria-label="Previous">‹</button>' : "") +
      media +
      (lb.list.length > 1 ? '<button type="button" class="lb-btn lb-nav next" data-lb="next" aria-label="Next">›</button>' : "") + "</div>" +
      '<div class="lb-bottom">' + esc(f.name || String(f.path).split("/").pop()) + " · use arrow keys to browse, Esc to close</div>";
  } catch (err) {
    lb.el.innerHTML = '<div class="lb-top"><span class="title">Could not open file</span><button type="button" class="lb-btn" data-lb="close">✕ Close</button></div><div class="lb-stage"><p style="color:#f4ecd9">' + esc(err.message) + "</p></div>";
  }
  lb.el.onclick = (e) => {
    const b = e.target.closest("[data-lb]");
    if (b) { lbAction(b.getAttribute("data-lb")); return; }
    if (e.target.classList.contains("lb-stage")) closeLightbox();
  };
}

async function lbAction(a) {
  if (a === "close") return closeLightbox();
  if (a === "prev") lb.idx = (lb.idx - 1 + lb.list.length) % lb.list.length;
  if (a === "next") lb.idx = (lb.idx + 1) % lb.list.length;
  if (a === "zoom") lb.zoom = !lb.zoom;
  if (a === "download") {
    const f = lb.list[lb.idx];
    await downloadPath(state.archive, f.path, f.name);
    return;
  }
  await drawLightbox();
}

function closeLightbox() { if (lb.el) lb.el.style.display = "none"; }
function lbOpen() { return lb.el && lb.el.style.display !== "none"; }

async function openDocument(path) {
  const p = state.currentPerson;
  const f = p ? fileByPath(p, path) : { path, kind: "other", name: path.split("/").pop(), label: path.split("/").pop() };
  if (f && (f.kind === "image")) return openLightbox(path);
  if (f && f.kind === "pdf") {
    lb.list = [f];
    lb.idx = 0;
    lb.zoom = false;
    lb.kind = "pdf";
    if (!lb.el) {
      lb.el = document.createElement("div");
      lb.el.className = "overlay";
      document.body.appendChild(lb.el);
    }
    lb.el.style.display = "flex";
    await drawLightbox();
    return;
  }
  let text = "";
  if (p && p.texts && (p.texts[path] != null || p.texts[state.archive.resolvePath(path)] != null)) {
    text = p.texts[path] != null ? p.texts[path] : p.texts[state.archive.resolvePath(path)];
  } else if (f && f.kind === "json" && f.meta) text = JSON.stringify(f.meta, null, 2);
  else if (p && /biography\.md$/.test(path)) text = p.biography;
  else if (p && /sources\.md$/.test(path)) text = p.sources;
  else if (!state.archive.standalone) {
    try { text = await state.archive.readText(path); } catch { text = ""; }
  }
  const title = f ? (f.label || f.name) : path.split("/").pop();
  if (!modalEl) { modalEl = document.createElement("div"); modalEl.className = "modal"; document.body.appendChild(modalEl); }
  const body = (f && f.kind === "markdown") ? '<div class="md">' + renderMarkdown(text, p) + "</div>" : "<pre>" + esc(text) + "</pre>";
  modalEl.innerHTML = '<div class="box"><div class="mhead"><h3>' + esc(title) + '</h3><button type="button" class="iconbtn" data-dl="1">Download</button><button type="button" class="iconbtn" data-mclose="1">✕ Close</button></div><div class="mbody">' + body + "</div></div>";
  modalEl.style.display = "flex";
  modalEl.onclick = async (e) => {
    if (e.target === modalEl || e.target.closest("[data-mclose]")) modalEl.style.display = "none";
    if (e.target.closest("[data-dl]") && !state.archive.standalone) await downloadPath(state.archive, path, f && f.name);
  };
}

function modalOpen() { return modalEl && modalEl.style.display !== "none"; }

window.addEventListener("hashchange", () => { if (state.archive) { render(); window.scrollTo(0, 0); } });
document.addEventListener("keydown", (e) => {
  if (lbOpen()) {
    if (e.key === "Escape") closeLightbox();
    else if (e.key === "ArrowLeft") lbAction("prev");
    else if (e.key === "ArrowRight") lbAction("next");
    return;
  }
  if (modalOpen() && e.key === "Escape") { modalEl.style.display = "none"; return; }
  if (e.key === "/" && state.archive && !/input|textarea|select/i.test((document.activeElement || {}).tagName || "")) {
    const tq = document.getElementById("topq");
    if (tq) { e.preventDefault(); tq.focus(); }
  }
});
document.addEventListener("click", (e) => {
  const sg = document.getElementById("topsuggest");
  if (sg && !e.target.closest(".topsearch")) sg.innerHTML = "";
});

async function boot() {
  try { state.lastHandle = await loadDirectoryHandle(); } catch { state.lastHandle = null; }
  render();
}

boot();
