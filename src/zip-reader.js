import { inflateSync } from "fflate";
import { isIgnoredPath, normalizePath } from "./util.js";

const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOC_SIG = 0x07064b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function u16(view, o) { return view.getUint16(o, true); }
function u32(view, o) { return view.getUint32(o, true); }
function u64(view, o) {
  const n = view.getBigUint64(o, true);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("ZIP64 size is too large for this browser");
  return Number(n);
}

async function readBytes(blob, start, length) {
  if (length <= 0) return new Uint8Array(0);
  const buf = await blob.slice(start, start + length).arrayBuffer();
  return new Uint8Array(buf);
}

function findEocd(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (u32(view, i) === EOCD_SIG) {
      const commentLen = u16(view, i + 20);
      if (i + 22 + commentLen === bytes.length) return i;
    }
  }
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (u32(view, i) === EOCD_SIG) return i;
  }
  return -1;
}

function decodeName(bytes, utf8) {
  if (utf8) return new TextDecoder("utf-8").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("latin1").decode(bytes);
  }
}

function readZip64Extra(extra, need) {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let o = 0;
  while (o + 4 <= extra.length) {
    const id = u16(view, o);
    const size = u16(view, o + 2);
    const start = o + 4;
    if (id === 0x0001) {
      let p = start;
      const out = {};
      if (need.uncomp && p + 8 <= start + size) { out.uncompSize = u64(view, p); p += 8; }
      if (need.comp && p + 8 <= start + size) { out.compSize = u64(view, p); p += 8; }
      if (need.offset && p + 8 <= start + size) { out.localOffset = u64(view, p); p += 8; }
      return out;
    }
    o = start + size;
  }
  return {};
}

export class ZipArchive {
  constructor(blob, name) {
    this.blob = blob;
    this.name = name || "archive.zip";
    this.entries = new Map();
    this.ready = false;
  }

  async open() {
    const size = this.blob.size;
    if (size < 22) throw new Error("This file is too small to be a ZIP archive");
    const tailLen = Math.min(size, 22 + 65535);
    const tail = await readBytes(this.blob, size - tailLen, tailLen);
    const eocdAt = findEocd(tail);
    if (eocdAt < 0) throw new Error("Could not find the ZIP directory. The file may be incomplete.");
    const eocdView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    let entries = u16(eocdView, eocdAt + 10);
    let cdSize = u32(eocdView, eocdAt + 12);
    let cdOffset = u32(eocdView, eocdAt + 16);
    const eocdAbs = size - tailLen + eocdAt;

    if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locStart = eocdAbs - 20;
      if (locStart < 0) throw new Error("ZIP64 locator is missing");
      const loc = await readBytes(this.blob, locStart, 20);
      const locView = new DataView(loc.buffer, loc.byteOffset, loc.byteLength);
      if (u32(locView, 0) !== ZIP64_LOC_SIG) throw new Error("ZIP64 locator is missing");
      const zip64Off = u64(locView, 8);
      const z64 = await readBytes(this.blob, zip64Off, 56);
      const z64View = new DataView(z64.buffer, z64.byteOffset, z64.byteLength);
      if (u32(z64View, 0) !== ZIP64_EOCD_SIG) throw new Error("ZIP64 directory is missing");
      entries = u64(z64View, 32);
      cdSize = u64(z64View, 40);
      cdOffset = u64(z64View, 48);
    }

    const cd = await readBytes(this.blob, cdOffset, cdSize);
    const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
    let o = 0;
    for (let i = 0; i < entries; i++) {
      if (o + 46 > cd.length || u32(view, o) !== CD_SIG) {
        throw new Error("ZIP directory is damaged");
      }
      const flags = u16(view, o + 8);
      const method = u16(view, o + 10);
      let compSize = u32(view, o + 20);
      let uncompSize = u32(view, o + 24);
      const nameLen = u16(view, o + 28);
      const extraLen = u16(view, o + 30);
      const commentLen = u16(view, o + 32);
      let localOffset = u32(view, o + 42);
      const nameBytes = cd.subarray(o + 46, o + 46 + nameLen);
      const extra = cd.subarray(o + 46 + nameLen, o + 46 + nameLen + extraLen);
      const utf8 = !!(flags & 0x800);
      const name = normalizePath(decodeName(nameBytes, utf8));
      if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
        const z = readZip64Extra(extra, {
          uncomp: uncompSize === 0xffffffff,
          comp: compSize === 0xffffffff,
          offset: localOffset === 0xffffffff
        });
        if (z.uncompSize != null) uncompSize = z.uncompSize;
        if (z.compSize != null) compSize = z.compSize;
        if (z.localOffset != null) localOffset = z.localOffset;
      }
      o += 46 + nameLen + extraLen + commentLen;
      if (!name || name.endsWith("/")) continue;
      if (flags & 0x1) throw new Error("Encrypted ZIP archives are not supported");
      if (isIgnoredPath(name)) continue;
      this.entries.set(name, { name, method, flags, compSize, uncompSize, localOffset });
    }
    this.ready = true;
    return this;
  }

  list() {
    return [...this.entries.values()].map((e) => ({ path: e.name, size: e.uncompSize }));
  }

  find(path) {
    const want = normalizePath(path);
    if (this.entries.has(want)) return this.entries.get(want);
    const lower = want.toLowerCase();
    for (const e of this.entries.values()) {
      if (e.name.toLowerCase() === lower) return e;
    }
    return null;
  }

  async extractBytes(path) {
    const entry = typeof path === "string" ? this.find(path) : path;
    if (!entry) throw new Error("File not found in ZIP: " + path);
    const head = await readBytes(this.blob, entry.localOffset, 30);
    const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (u32(hv, 0) !== LOCAL_SIG) throw new Error("ZIP local header is damaged for " + entry.name);
    const nameLen = u16(hv, 26);
    const extraLen = u16(hv, 28);
    const dataStart = entry.localOffset + 30 + nameLen + extraLen;
    const compressed = await readBytes(this.blob, dataStart, entry.compSize);
    if (entry.method === 0) return compressed;
    if (entry.method === 8) {
      try {
        return inflateSync(compressed);
      } catch (err) {
        throw new Error("Could not decompress " + entry.name);
      }
    }
    throw new Error("Unsupported ZIP compression method " + entry.method + " for " + entry.name);
  }

  async extractBlob(path, type) {
    const bytes = await this.extractBytes(path);
    return new Blob([bytes], { type: type || "application/octet-stream" });
  }

  async extractText(path) {
    const bytes = await this.extractBytes(path);
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function mimeFor(path) {
  const ext = normalizePath(path).split(".").pop().toLowerCase();
  return ({
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
    pdf: "application/pdf",
    txt: "text/plain",
    md: "text/markdown",
    json: "application/json",
    html: "text/html",
    htm: "text/html",
    ged: "text/plain"
  })[ext] || "application/octet-stream";
}
