import {
  assembleFromManifest,
  mergeGedcomInto,
  normalizeArchiveData,
  parseFamilyTreeDataJs,
  parseGedcom,
  parseManifestJson,
  recomputeStats
} from "./parse.js";
import { mimeFor, ZipArchive } from "./zip-reader.js";
import {
  basename,
  classifyFile,
  folderId,
  isIgnoredPath,
  labelFor,
  normalizePath
} from "./util.js";

const MAX_URLS = 36;

function detectRoot(paths) {
  const norms = paths.map(normalizePath).filter((p) => p && !isIgnoredPath(p));
  const markers = ["site/data.js", "data.js", "manifest.json"];
  let best = null;
  for (const marker of markers) {
    for (const p of norms) {
      if (p === marker || p.endsWith("/" + marker)) {
        const prefix = p === marker ? "" : p.slice(0, p.length - marker.length);
        if (best == null || prefix.length < best.length) best = prefix;
      }
    }
  }
  if (best != null) return best;
  const folders = new Set();
  for (const p of norms) {
    const parts = p.split("/");
    if (parts.length >= 2 && /^[A-Za-z]*\d+[A-Za-z0-9]*-/.test(parts[parts.length - 2] || parts[0])) {
      folders.add(parts.slice(0, -1).join("/"));
    }
  }
  if (folders.size) {
    const sample = [...folders][0];
    const parent = sample.includes("/") ? sample.slice(0, sample.lastIndexOf("/") + 1) : "";
    const sameParent = [...folders].every((f) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/") + 1) : "") === parent);
    if (sameParent) return parent;
  }
  return "";
}

function stripRoot(path, root) {
  const p = normalizePath(path);
  if (!root) return p;
  return p.startsWith(root) ? p.slice(root.length) : p;
}

class BlobUrlCache {
  constructor() {
    this.map = new Map();
    this.order = [];
  }
  has(path) { return this.map.has(path); }
  get(path) { return this.map.get(path) || null; }
  set(path, url) {
    if (this.map.has(path)) {
      this.order = this.order.filter((p) => p !== path);
    }
    this.map.set(path, url);
    this.order.push(path);
    while (this.order.length > MAX_URLS) {
      const old = this.order.shift();
      const u = this.map.get(old);
      this.map.delete(old);
      if (u) URL.revokeObjectURL(u);
    }
  }
  revokeAll() {
    for (const url of this.map.values()) URL.revokeObjectURL(url);
    this.map.clear();
    this.order = [];
  }
  revokeExcept(keep) {
    const keepSet = new Set(keep);
    for (const path of [...this.map.keys()]) {
      if (keepSet.has(path)) continue;
      const url = this.map.get(path);
      this.map.delete(path);
      this.order = this.order.filter((p) => p !== path);
      if (url) URL.revokeObjectURL(url);
    }
  }
}

export class LoadedArchive {
  constructor() {
    this.sourceName = "";
    this.sourceKind = "";
    this.data = null;
    this.files = new Map();
    this.root = "";
    this.gedPath = "";
    this.mediaCount = 0;
    this.urls = new BlobUrlCache();
    this.textCache = new Map();
    this.zip = null;
    this.dirHandle = null;
    this.fileMap = null;
    this.standalone = false;
  }

  personMap() {
    const map = new Map();
    for (const p of this.data.people) map.set(p.id, p);
    return map;
  }

  familyMap() {
    const map = new Map();
    for (const f of this.data.families) map.set(f.id, f);
    return map;
  }

  resolvePath(path) {
    const p = normalizePath(path);
    if (this.files.has(p)) return p;
    if (this.root && this.files.has(this.root + p)) return this.root + p;
    const lower = p.toLowerCase();
    for (const key of this.files.keys()) {
      if (key.toLowerCase() === lower) return key;
    }
    return p;
  }

  async readText(path) {
    const key = this.resolvePath(path);
    if (this.textCache.has(key)) return this.textCache.get(key);
    let text = "";
    if (this.zip) text = await this.zip.extractText(key);
    else if (this.fileMap && this.fileMap.has(key)) text = await this.fileMap.get(key).text();
    else if (this.dirHandle) {
      const file = await fileFromHandle(this.dirHandle, key);
      text = await file.text();
    } else {
      throw new Error("No archive source for " + path);
    }
    this.textCache.set(key, text);
    return text;
  }

  async readBlob(path) {
    const key = this.resolvePath(path);
    const type = mimeFor(key);
    if (this.zip) return this.zip.extractBlob(key, type);
    if (this.fileMap && this.fileMap.has(key)) return this.fileMap.get(key);
    if (this.dirHandle) return fileFromHandle(this.dirHandle, key);
    throw new Error("No archive source for " + path);
  }

  async urlFor(path) {
    const key = this.resolvePath(path);
    const cached = this.urls.get(key);
    if (cached) return cached;
    const blob = await this.readBlob(key);
    const url = URL.createObjectURL(blob);
    this.urls.set(key, url);
    return url;
  }

  retainUrls(paths) {
    const keys = paths.map((p) => this.resolvePath(p));
    this.urls.revokeExcept(keys);
  }

  close() {
    this.urls.revokeAll();
    this.textCache.clear();
    this.files.clear();
    this.fileMap = null;
    this.zip = null;
    this.dirHandle = null;
    this.data = null;
  }
}

async function fileFromHandle(root, path) {
  const parts = normalizePath(path).split("/").filter(Boolean);
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i]);
  }
  const fh = await dir.getFileHandle(parts[parts.length - 1]);
  return fh.getFile();
}

async function walkDirectory(handle, prefix, out) {
  for await (const [name, child] of handle.entries()) {
    const path = prefix ? prefix + "/" + name : name;
    if (isIgnoredPath(path)) continue;
    if (child.kind === "directory") await walkDirectory(child, path, out);
    else {
      const file = await child.getFile();
      out.push({ path, size: file.size, file });
    }
  }
}

function indexFiles(archive, entries) {
  archive.files.clear();
  for (const e of entries) {
    const path = normalizePath(e.path);
    if (!path || isIgnoredPath(path)) continue;
    archive.files.set(path, { path, size: e.size || 0 });
  }
}

function findPath(archive, candidates) {
  const keys = [...archive.files.keys()];
  for (const c of candidates) {
    const want = normalizePath((archive.root || "") + c);
    if (archive.files.has(want)) return want;
    const hit = keys.find((k) => k.toLowerCase() === want.toLowerCase());
    if (hit) return hit;
  }
  for (const c of candidates) {
    const hit = keys.find((k) => k === c || k.endsWith("/" + c));
    if (hit) return hit;
  }
  return "";
}

function personFolders(archive) {
  const folders = new Set();
  for (const path of archive.files.keys()) {
    const rel = stripRoot(path, archive.root);
    const parts = rel.split("/");
    if (parts.length >= 2 && /^[A-Za-z]*\d+[A-Za-z0-9]*-.+/.test(parts[0])) folders.add(parts[0]);
  }
  return [...folders];
}

function attachMedia(archive) {
  const byFolder = new Map();
  for (const p of archive.data.people) {
    if (p.folder) byFolder.set(normalizePath(p.folder).replace(/\/$/, ""), p);
  }
  for (const folder of personFolders(archive)) {
    const id = folderId(folder);
    let person = archive.data.people.find((p) => p.id === id) || byFolder.get(folder);
    if (!person) continue;
    if (!person.folder) person.folder = folder;
    byFolder.set(folder, person);
  }

  for (const person of archive.data.people) {
    const folder = normalizePath(person.folder || "");
    if (!folder) continue;
    const prefix = (archive.root || "") + folder + "/";
    const discovered = [];
    for (const [path, meta] of archive.files) {
      if (!path.startsWith(prefix) && !path.toLowerCase().startsWith(prefix.toLowerCase())) continue;
      const relIn = path.slice(prefix.length);
      if (!relIn || relIn.endsWith("/")) continue;
      if (relIn === "biography.md" || relIn === "sources.md") continue;
      const { kind, group } = classifyFile(relIn);
      discovered.push({
        path,
        name: basename(relIn),
        kind,
        group,
        label: labelFor(relIn),
        bytes: meta.size
      });
    }
    if (discovered.length) {
      const existing = new Map(person.files.map((f) => [normalizePath(f.path).replace(/^\.\//, ""), f]));
      for (const f of discovered) {
        const rel = stripRoot(f.path, archive.root);
        if (![...existing.keys()].some((k) => k === rel || k.endsWith("/" + f.name) || k === f.path)) {
          person.files.push(f);
        } else {
          const match = person.files.find((x) => basename(x.path) === f.name || normalizePath(x.path).endsWith(rel));
          if (match) {
            match.path = f.path;
            if (match.bytes == null) match.bytes = f.bytes;
            if (!match.kind) match.kind = f.kind;
          }
        }
      }
    } else {
      person.files = person.files.map((f) => {
        const raw = normalizePath(f.path);
        const resolved = archive.resolvePath(raw.startsWith(folder) ? raw : folder + "/" + basename(raw));
        return { ...f, path: archive.files.has(resolved) ? resolved : (archive.files.has(raw) ? raw : f.path) };
      });
    }
  }

  let media = 0;
  for (const person of archive.data.people) {
    media += person.files.filter((f) => f.kind === "image" || f.kind === "pdf").length;
  }
  archive.mediaCount = media;
  recomputeStats(archive.data);
}

async function hydrateTexts(archive) {
  for (const person of archive.data.people) {
    const folder = normalizePath(person.folder || "");
    if (!folder) continue;
    const bioPath = findPath(archive, [folder + "/biography.md"]);
    const srcPath = findPath(archive, [folder + "/sources.md"]);
    if (bioPath && !person.biography) {
      try { person.biography = await archive.readText(bioPath); } catch { /* optional */ }
    }
    if (srcPath && !person.sources) {
      try { person.sources = await archive.readText(srcPath); } catch { /* optional */ }
    }
    for (const f of person.files) {
      if (f.kind !== "text" && f.kind !== "markdown" && f.kind !== "json") continue;
      const key = f.path;
      if (person.texts[key] || person.texts["./" + stripRoot(key, archive.root)]) continue;
      try {
        const text = await archive.readText(key);
        person.texts[key] = text;
        if (f.kind === "json") {
          try { f.meta = JSON.parse(text); } catch { /* ignore */ }
        }
      } catch { /* missing file */ }
    }
  }
  recomputeStats(archive.data);
}

async function loadDataFromArchive(archive) {
  const dataPath = findPath(archive, ["site/data.js", "data.js"]);
  const manifestPath = findPath(archive, ["manifest.json"]);
  const ged = [...archive.files.keys()].find((p) => p.toLowerCase().endsWith(".ged") && !isIgnoredPath(p));
  archive.gedPath = ged || "";

  if (dataPath) {
    const text = await archive.readText(dataPath);
    archive.data = parseFamilyTreeDataJs(text);
  } else if (manifestPath) {
    const manifest = parseManifestJson(await archive.readText(manifestPath));
    archive.data = assembleFromManifest(manifest, personFolders(archive));
  } else if (personFolders(archive).length) {
    archive.data = assembleFromManifest({}, personFolders(archive));
  } else {
    throw new Error("No site/data.js, data.js, or manifest.json was found in this archive.");
  }

  if ((!dataPath || !archive.data.families.length) && archive.gedPath) {
    try {
      const gedText = await archive.readText(archive.gedPath);
      mergeGedcomInto(archive.data, parseGedcom(gedText));
    } catch { /* optional */ }
  }

  attachMedia(archive);
  await hydrateTexts(archive);
  archive.data = normalizeArchiveData(archive.data);
  attachMedia(archive);
}

export async function loadFromDirectoryHandle(handle) {
  const archive = new LoadedArchive();
  archive.sourceKind = "folder";
  archive.sourceName = handle.name || "FamilyTree folder";
  archive.dirHandle = handle;
  const listed = [];
  await walkDirectory(handle, "", listed);
  archive.root = detectRoot(listed.map((e) => e.path));
  indexFiles(archive, listed);
  const fileMap = new Map();
  for (const e of listed) fileMap.set(normalizePath(e.path), e.file);
  archive.fileMap = fileMap;
  await loadDataFromArchive(archive);
  return archive;
}

export async function loadFromFileList(fileList, label) {
  const files = [...fileList];
  if (!files.length) throw new Error("No files were selected");
  const archive = new LoadedArchive();
  archive.sourceKind = "folder";
  const rels = files.map((f) => normalizePath(f.webkitRelativePath || f.name));
  archive.root = detectRoot(rels);
  const top = rels[0] && rels[0].includes("/") ? rels[0].split("/")[0] : "";
  archive.sourceName = label || top || "Selected folder";
  const fileMap = new Map();
  const listed = [];
  files.forEach((file, i) => {
    const path = rels[i];
    if (isIgnoredPath(path)) return;
    fileMap.set(path, file);
    listed.push({ path, size: file.size });
  });
  archive.fileMap = fileMap;
  indexFiles(archive, listed);
  await loadDataFromArchive(archive);
  return archive;
}

export async function loadFromZipFile(file) {
  const archive = new LoadedArchive();
  archive.sourceKind = "zip";
  archive.sourceName = file.name || "archive.zip";
  const zip = new ZipArchive(file, file.name);
  await zip.open();
  archive.zip = zip;
  const listed = zip.list();
  archive.root = detectRoot(listed.map((e) => e.path));
  indexFiles(archive, listed);
  await loadDataFromArchive(archive);
  return archive;
}

export async function loadStandaloneFile(file) {
  const archive = new LoadedArchive();
  archive.sourceKind = "file";
  archive.sourceName = file.name;
  archive.standalone = true;
  const text = await file.text();
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".json")) {
    const manifest = parseManifestJson(text);
    archive.data = assembleFromManifest(manifest, []);
  } else {
    archive.data = parseFamilyTreeDataJs(text);
  }
  archive.mediaCount = archive.data.people.reduce((n, p) => n + p.files.filter((f) => f.kind === "image" || f.kind === "pdf").length, 0);
  return archive;
}

export async function downloadGed(archive) {
  if (!archive.gedPath) return;
  const blob = await archive.readBlob(archive.gedPath);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = basename(archive.gedPath);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function downloadPath(archive, path, filename) {
  const blob = await archive.readBlob(path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || basename(path);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
