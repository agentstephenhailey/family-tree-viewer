export function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

export function normalizePath(p) {
  return String(p || "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/");
}

export function basename(p) {
  const n = normalizePath(p);
  const i = n.lastIndexOf("/");
  return i === -1 ? n : n.slice(i + 1);
}

export function dirname(p) {
  const n = normalizePath(p);
  const i = n.lastIndexOf("/");
  return i === -1 ? "" : n.slice(0, i);
}

export function extname(p) {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i === -1 ? "" : b.slice(i).toLowerCase();
}

export function yearOf(s) {
  const m = /\b(1[0-9]\d\d|20\d\d)\b/.exec(s || "");
  return m ? m[1] : "";
}

export function lifespan(p) {
  if (!p) return "";
  const b = yearOf(p.birth);
  const d = yearOf(p.death);
  if (b && d) return b + " – " + d;
  if (b) return "b. " + b;
  if (d) return "d. " + d;
  if (p.living) return "Living";
  return "";
}

export function initials(name) {
  const n = String(name || "")
    .replace(/"[^"]*"|\([^)]*\)/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const a = n[0] ? n[0][0] : "";
  const b = n.length > 1 ? n[n.length - 1][0] : "";
  return ((a + b) || "?").toUpperCase();
}

export function fmtBytes(n) {
  if (n == null || Number.isNaN(n)) return "";
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(0) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}

export function safeHttpUrl(u) {
  const s = String(u || "").trim();
  if (!/^https?:\/\//i.test(s)) return "";
  try {
    const url = new URL(s);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch {
    /* ignore */
  }
  return "";
}

export function titleInitials(title) {
  const words = String(title || "Archive")
    .replace(/[^A-Za-z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return "FT";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function branchClass(branch) {
  const b = String(branch || "Unlinked");
  if (/^paternal$/i.test(b)) return "b-Paternal";
  if (/^maternal$/i.test(b)) return "b-Maternal";
  if (/^spouse$/i.test(b)) return "b-Spouse";
  if (/^unlinked$/i.test(b)) return "b-Unlinked";
  let h = 0;
  for (let i = 0; i < b.length; i++) h = (h * 31 + b.charCodeAt(i)) >>> 0;
  return "b-dyn-" + (h % 6);
}

export function isIgnoredPath(path) {
  const p = normalizePath(path);
  if (!p) return true;
  const parts = p.split("/");
  return parts.some((part) =>
    part === "__MACOSX" ||
    part === ".DS_Store" ||
    part.startsWith("._") ||
    part.startsWith(".")
  );
}

export const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
export const TEXT_EXT = new Set([".txt", ".md"]);

export function classifyFile(relInFolder) {
  const name = basename(relInFolder);
  const ext = extname(name);
  const low = normalizePath(relInFolder).toLowerCase();
  if (IMAGE_EXT.has(ext)) {
    let group = "Family records";
    if (low.includes("bio-docs/")) group = "Newspaper & document images";
    else if (name.toLowerCase().startsWith("photo-")) group = "Memorial photos";
    return { kind: "image", group };
  }
  if (ext === ".pdf") return { kind: "pdf", group: "PDF documents" };
  if (ext === ".html" || ext === ".htm") return { kind: "html", group: "Saved web pages" };
  if (ext === ".txt") return { kind: "text", group: "Transcripts & notes" };
  if (ext === ".md") return { kind: "markdown", group: "Transcripts & notes" };
  if (ext === ".json") return { kind: "json", group: "Memorial metadata" };
  return { kind: "other", group: "Other files" };
}

export function labelFor(relInFolder) {
  const name = basename(relInFolder);
  const stem = name.replace(/\.[^.]+$/, "");
  const sub = dirname(relInFolder);
  const photo = /^photo-(\d+)-(.+)/i.exec(stem);
  if (photo) return "Memorial photo " + photo[1] + ": " + photo[2].replace(/-/g, " ");
  if (name === "bio.txt") return "Memorial biography";
  if (name === "obituary.txt") return "Obituary";
  if (name === "memorial.json") return "Memorial metadata";
  if (name === "sources.md") return "Sources & notes";
  if (name === "biography.md") return "Biography";
  let words = stem.replace(/[_-]+/g, " ").trim();
  if (sub && sub !== "bio-docs") words += " (" + sub.replace(/-/g, " ") + ")";
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

export function folderId(folder) {
  const base = basename(folder);
  const m = /^([A-Za-z]*\d+[A-Za-z0-9]*)-/.exec(base);
  return m ? m[1] : base.split("-")[0] || base;
}

export function folderDisplayName(folder) {
  const base = basename(folder);
  const i = base.indexOf("-");
  return (i === -1 ? base : base.slice(i + 1)).replace(/-/g, " ");
}
