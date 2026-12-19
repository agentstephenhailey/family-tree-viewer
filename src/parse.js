import { folderDisplayName, folderId, normalizePath } from "./util.js";

function stripLeadingComments(text) {
  let s = String(text || "").replace(/^\uFEFF/, "");
  while (true) {
    const trimmed = s.replace(/^\s+/, "");
    if (trimmed.startsWith("//")) {
      const nl = trimmed.indexOf("\n");
      s = nl === -1 ? "" : trimmed.slice(nl + 1);
      continue;
    }
    if (trimmed.startsWith("/*")) {
      const end = trimmed.indexOf("*/");
      if (end === -1) throw new Error("Unclosed comment in data.js");
      s = trimmed.slice(end + 2);
      continue;
    }
    return trimmed;
  }
}

export function parseFamilyTreeDataJs(text) {
  let s = stripLeadingComments(text);
  const assign = /^(?:window\s*\.\s*)?FAMILY_TREE_DATA\s*=\s*/.exec(s);
  if (assign) s = s.slice(assign[0].length);
  s = s.trim();
  if (s.endsWith(";")) s = s.slice(0, -1).trim();
  if (!s.startsWith("{")) {
    throw new Error("Could not find FAMILY_TREE_DATA JSON in data.js");
  }
  let data;
  try {
    data = JSON.parse(s);
  } catch (err) {
    throw new Error("data.js is not valid JSON after removing the assignment wrapper");
  }
  return normalizeArchiveData(data);
}

export function parseManifestJson(text) {
  let data;
  try {
    data = JSON.parse(String(text || "").replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("manifest.json is not valid JSON");
  }
  return data;
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function emptyPerson(id) {
  return {
    id,
    name: id,
    surname: "",
    gender: "",
    branch: "",
    generation: "",
    genNum: null,
    relation: "",
    status: "Unknown",
    birth: "",
    death: "",
    burial: "",
    occupation: "",
    military: "",
    bioHighlight: "",
    fagUrl: "",
    fagId: "",
    fagNote: "",
    recordNote: "",
    folder: "",
    biography: "",
    sources: "",
    texts: {},
    files: [],
    parents: [],
    spouses: [],
    children: [],
    siblings: [],
    familiesAsSpouse: [],
    familyAsChild: null,
    living: false,
    hasBiography: false,
    mediaCount: 0,
    hasMedia: false
  };
}

export function normalizeArchiveData(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const peopleIn = asArray(src.people);
  const people = peopleIn.map((p, i) => {
    const base = emptyPerson(String(p.id || "P" + (i + 1)));
    const out = { ...base, ...p };
    out.id = String(out.id);
    out.name = String(out.name || out.id);
    out.surname = String(out.surname || "");
    out.status = out.status || "Unknown";
    out.files = asArray(out.files).map((f) => ({
      path: f.path || "",
      name: f.name || "",
      kind: f.kind || "other",
      group: f.group || "Other files",
      label: f.label || f.name || "",
      bytes: f.bytes == null ? null : f.bytes,
      recordType: f.recordType,
      meta: f.meta
    }));
    out.texts = out.texts && typeof out.texts === "object" ? { ...out.texts } : {};
    out.biography = String(out.biography || "");
    out.sources = String(out.sources || "");
    out.parents = asArray(out.parents).map(String);
    out.spouses = asArray(out.spouses).map(String);
    out.children = asArray(out.children).map(String);
    out.siblings = asArray(out.siblings).map(String);
    out.familiesAsSpouse = asArray(out.familiesAsSpouse).map(String);
    out.living = !!out.living;
    if (out.genNum == null) {
      const m = /(?:Gen(?:eration)?\s*)(\d+)/i.exec(out.generation || "");
      out.genNum = m ? Number(m[1]) : null;
    }
    return out;
  });

  const families = asArray(src.families).map((f, i) => ({
    id: String(f.id || "F" + (i + 1)),
    husband: f.husband ? String(f.husband) : null,
    wife: f.wife ? String(f.wife) : null,
    children: asArray(f.children).map(String),
    date: f.date || "",
    place: f.place || "",
    note: f.note || ""
  }));

  const data = {
    title: String(src.title || "Family Tree Archive"),
    subtitle: String(src.subtitle || ""),
    generated: String(src.generated || ""),
    rootId: src.rootId ? String(src.rootId) : (people[0] ? people[0].id : ""),
    spouseRootId: src.spouseRootId ? String(src.spouseRootId) : "",
    stats: src.stats && typeof src.stats === "object" ? { ...src.stats } : {},
    people,
    families,
    deadEnds: asArray(src.deadEnds)
  };

  linkRelationships(data);
  recomputeStats(data);
  return data;
}

export function linkRelationships(data) {
  const byId = new Map(data.people.map((p) => [p.id, p]));
  for (const p of data.people) {
    p.parents = [];
    p.spouses = [];
    p.children = [];
    p.siblings = [];
    p.familiesAsSpouse = [];
    p.familyAsChild = null;
  }
  const childFamily = new Map();
  for (const f of data.families) {
    for (const ch of f.children) {
      if (!childFamily.has(ch)) childFamily.set(ch, f.id);
    }
  }
  const famById = new Map(data.families.map((f) => [f.id, f]));
  for (const p of data.people) {
    const fid = childFamily.get(p.id) || null;
    p.familyAsChild = fid;
    if (fid && famById.has(fid)) {
      const f = famById.get(fid);
      p.parents = [f.husband, f.wife].filter(Boolean);
      p.siblings = f.children.filter((id) => id !== p.id && byId.has(id));
    }
  }
  for (const f of data.families) {
    if (f.husband && f.wife && byId.has(f.husband) && byId.has(f.wife)) {
      const h = byId.get(f.husband);
      const w = byId.get(f.wife);
      if (!h.spouses.includes(f.wife)) h.spouses.push(f.wife);
      if (!w.spouses.includes(f.husband)) w.spouses.push(f.husband);
    }
    for (const par of [f.husband, f.wife]) {
      if (!par || !byId.has(par)) continue;
      const person = byId.get(par);
      if (!person.familiesAsSpouse.includes(f.id)) person.familiesAsSpouse.push(f.id);
      for (const ch of f.children) {
        if (byId.has(ch) && !person.children.includes(ch)) person.children.push(ch);
      }
    }
  }
}

export function recomputeStats(data) {
  for (const p of data.people) {
    p.hasBiography = !!(p.biography && String(p.biography).trim());
    p.mediaCount = p.files.filter((f) => f.kind === "image" || f.kind === "pdf" || f.kind === "html").length;
    p.hasMedia = p.mediaCount > 0 || p.files.length > 0;
  }
  const images = data.people.reduce((n, p) => n + p.files.filter((f) => f.kind === "image").length, 0);
  const linked = data.people.reduce((n, p) => n + p.files.length, 0);
  data.stats = {
    people: data.people.length,
    biographies: data.people.filter((p) => p.hasBiography).length,
    personFolders: data.people.filter((p) => p.folder).length,
    linkedFiles: linked,
    images,
    families: data.families.length,
    living: data.people.filter((p) => p.living).length,
    ...data.stats,
    people: data.people.length,
    biographies: data.people.filter((p) => p.hasBiography).length,
    images,
    linkedFiles: linked,
    families: data.families.length,
    living: data.people.filter((p) => p.living).length
  };
}

function gedValue(lines, start, tag) {
  const prefix = "1 " + tag + " ";
  const prefix2 = "2 " + tag + " ";
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("0 ")) break;
    if (line.startsWith(prefix) || line.startsWith(prefix2)) {
      return line.slice(line.indexOf(tag) + tag.length).trim();
    }
  }
  return "";
}

export function parseGedcom(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const people = [];
  const families = [];
  let cur = null;
  let event = null;
  for (const raw of lines) {
    const line = raw.trimEnd();
    const m = /^(\d+)\s+(?:(@[^@]+@)\s+)?(\S+)(?:\s+(.*))?$/.exec(line);
    if (!m) continue;
    const level = Number(m[1]);
    const xref = m[2] ? m[2].replace(/@/g, "") : "";
    const tag = m[3];
    const value = m[4] || "";
    if (level === 0) {
      cur = null;
      event = null;
      if (tag === "INDI") {
        cur = emptyPerson(xref || "I" + (people.length + 1));
        cur._ged = true;
        people.push(cur);
      } else if (tag === "FAM") {
        cur = { id: xref || "F" + (families.length + 1), husband: null, wife: null, children: [], date: "", place: "", note: "" };
        families.push(cur);
      }
      continue;
    }
    if (!cur) continue;
    if (cur._ged) {
      if (level === 1) {
        event = tag;
        if (tag === "NAME") cur.name = value.replace(/\//g, " ").replace(/\s+/g, " ").trim() || cur.name;
        else if (tag === "SEX") cur.gender = value;
        else if (tag === "OCCU") cur.occupation = value;
        else if (tag === "NOTE" && !cur.biography) cur.recordNote = value;
      } else if (level === 2 && event === "BIRT") {
        if (tag === "DATE") cur.birth = [value, cur._birthPlace].filter(Boolean).join(", ");
        if (tag === "PLAC") {
          cur._birthPlace = value;
          cur.birth = [cur.birth, value].filter(Boolean).join(", ");
        }
      } else if (level === 2 && event === "DEAT") {
        if (tag === "DATE") cur.death = [value, cur._deathPlace].filter(Boolean).join(", ");
        if (tag === "PLAC") {
          cur._deathPlace = value;
          cur.death = [cur.death, value].filter(Boolean).join(", ");
        }
      } else if (level === 2 && event === "BURI" && tag === "PLAC") {
        cur.burial = value;
      }
    } else {
      if (level === 1 && tag === "HUSB") cur.husband = value.replace(/@/g, "");
      if (level === 1 && tag === "WIFE") cur.wife = value.replace(/@/g, "");
      if (level === 1 && tag === "CHIL") cur.children.push(value.replace(/@/g, ""));
      if (level === 1 && tag === "MARR") event = "MARR";
      if (level === 2 && event === "MARR" && tag === "DATE") cur.date = value;
      if (level === 2 && event === "MARR" && tag === "PLAC") cur.place = value;
    }
  }
  for (const p of people) {
    delete p._ged;
    delete p._birthPlace;
    delete p._deathPlace;
    const parts = String(p.name || "").trim().split(/\s+/);
    p.surname = parts.length ? parts[parts.length - 1] : "";
    p.living = !p.death;
  }
  return { people, families };
}

export function assembleFromManifest(manifest, folderNames) {
  const people = [];
  const listed = Array.isArray(manifest?.people) ? manifest.people : [];
  const seen = new Set();
  for (const row of listed) {
    const folder = normalizePath(row.folder || row.path || "");
    const id = String(row.id || folderId(folder) || "");
    if (!id) continue;
    seen.add(id);
    const p = emptyPerson(id);
    p.folder = folder;
    p.name = row.name || folderDisplayName(folder) || id;
    p.surname = row.surname || "";
    p.gender = row.gender || "";
    p.branch = row.branch || "";
    p.generation = row.generation || "";
    p.relation = row.relation || "";
    p.status = row.status || "Unknown";
    p.birth = row.birth || "";
    p.death = row.death || "";
    p.burial = row.burial || "";
    p.occupation = row.occupation || "";
    p.military = row.military || "";
    p.fagUrl = row.fagUrl || "";
    p.fagId = row.fagId || "";
    people.push(p);
  }
  for (const folder of folderNames) {
    const id = folderId(folder);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const p = emptyPerson(id);
    p.folder = folder;
    p.name = folderDisplayName(folder) || id;
    people.push(p);
  }
  return normalizeArchiveData({
    title: manifest?.title || "Family Tree Archive",
    subtitle: manifest?.subtitle || "",
    generated: manifest?.generated || "",
    rootId: manifest?.rootId || (people[0] && people[0].id) || "",
    spouseRootId: manifest?.spouseRootId || "",
    people,
    families: Array.isArray(manifest?.families) ? manifest.families : [],
    deadEnds: manifest?.deadEnds || []
  });
}

export function mergeGedcomInto(data, ged) {
  if (!ged || !ged.people.length) return data;
  const byId = new Map(data.people.map((p) => [p.id, p]));
  for (const gp of ged.people) {
    if (byId.has(gp.id)) {
      const p = byId.get(gp.id);
      if (!p.birth && gp.birth) p.birth = gp.birth;
      if (!p.death && gp.death) p.death = gp.death;
      if (!p.burial && gp.burial) p.burial = gp.burial;
      if (!p.occupation && gp.occupation) p.occupation = gp.occupation;
      if (!p.gender && gp.gender) p.gender = gp.gender;
      if ((!p.name || p.name === p.id) && gp.name) p.name = gp.name;
    } else {
      data.people.push(gp);
      byId.set(gp.id, gp);
    }
  }
  if (!data.families.length && ged.families.length) data.families = ged.families;
  if (!data.rootId && data.people[0]) data.rootId = data.people[0].id;
  linkRelationships(data);
  recomputeStats(data);
  return data;
}
