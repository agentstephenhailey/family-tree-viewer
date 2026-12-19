import { esc, safeHttpUrl } from "./util.js";

function linkify(s) {
  return s.replace(/(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:])/g, (u) => {
    const href = safeHttpUrl(u);
    if (!href) return u;
    return '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + u + "</a>";
  });
}

export function findPersonFile(person, ref) {
  if (!person) return null;
  const clean = String(ref || "").trim().replace(/^\.\//, "");
  const files = person.files.slice();
  if (person.folder) {
    if (person.biography) files.push({ path: person.folder + "/biography.md", name: "biography.md", kind: "markdown" });
    if (person.sources) files.push({ path: person.folder + "/sources.md", name: "sources.md", kind: "markdown" });
  }
  const base = clean.split("/").pop();
  return files.find((f) => normalizeLoose(f.path) === normalizeLoose((person.folder || "") + "/" + clean)) ||
    files.find((f) => f.name === base) ||
    null;
}

function normalizeLoose(p) {
  return String(p || "").replace(/^\.\//, "").replace(/\\/g, "/");
}

function inline(s, person) {
  let out = esc(s);
  out = out.replace(/`([^`]+)`/g, (m, code) => {
    const f = person ? findPersonFile(person, code) : null;
    return "<code" + (f ? ' class="linked" data-file="' + esc(f.path) + '" title="Open ' + esc(code) + '"' : "") + ">" + code + "</code>";
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, "$1<em>$2</em>");
  out = out.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (m, label, href) => {
    const safe = safeHttpUrl(href);
    if (!safe) return label;
    return '<a href="' + esc(safe) + '" target="_blank" rel="noopener noreferrer">' + label + "</a>";
  });
  const parts = out.split(/(<a [^>]*>.*?<\/a>)/g);
  return parts.map((part, i) => (i % 2 === 1 ? part : linkify(part))).join("");
}

export function renderMarkdown(md, person) {
  const lines = String(md || "").replace(/\r/g, "").split("\n");
  const out = [];
  let list = null;
  let para = [];
  let quote = [];
  const closeList = () => { if (list) { out.push("</" + list + ">"); list = null; } };
  const closePara = () => { if (para.length) { out.push("<p>" + inline(para.join(" "), person) + "</p>"); para = []; } };
  const closeQuote = () => { if (quote.length) { out.push("<blockquote>" + inline(quote.join(" "), person) + "</blockquote>"); quote = []; } };
  const closeAll = () => { closeList(); closePara(); closeQuote(); };

  for (const line of lines) {
    const t = line.trim();
    if (!t) { closeAll(); continue; }
    let m;
    if ((m = /^(#{1,4})\s+(.*)$/.exec(t))) {
      closeAll();
      const l = Math.min(m[1].length, 3);
      out.push("<h" + l + ">" + inline(m[2], person) + "</h" + l + ">");
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(t)) { closeAll(); out.push("<hr>"); continue; }
    if ((m = /^>\s?(.*)$/.exec(t))) { closeList(); closePara(); quote.push(m[1]); continue; }
    if ((m = /^[-*+]\s+(.*)$/.exec(t))) {
      closePara(); closeQuote();
      const nested = /^\s{2,}/.test(line);
      if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; }
      out.push("<li" + (nested ? ' style="margin-left:1.2em"' : "") + ">" + inline(m[1], person) + "</li>");
      continue;
    }
    if ((m = /^\d+[.)]\s+(.*)$/.exec(t))) {
      closePara(); closeQuote();
      if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol"; }
      out.push("<li>" + inline(m[1], person) + "</li>");
      continue;
    }
    if (list && /^\s{2,}/.test(line)) {
      const last = out.length - 1;
      if (last >= 0 && /<\/li>$/.test(out[last])) {
        out[last] = out[last].replace(/<\/li>$/, " " + inline(t, person) + "</li>");
        continue;
      }
    }
    closeList();
    closeQuote();
    para.push(t);
  }
  closeAll();
  return out.join("\n");
}
