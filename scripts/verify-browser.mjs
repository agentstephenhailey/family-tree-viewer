import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import puppeteer from "puppeteer-core";

const root = new URL("..", import.meta.url).pathname;
const dist = join(root, "dist");
const work = join(tmpdir(), "ftv-verify-" + Date.now());
const fixture = join(work, "FamilyTree");

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

function write(path, data) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, data);
}

function buildFixture() {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(fixture, { recursive: true });

  const data = {
    title: "Example Family Archive",
    subtitle: "A fictional archive used only for automated checks",
    generated: "2026-01-15",
    rootId: "P001",
    spouseRootId: "P002",
    stats: {},
    people: [
      {
        id: "P001",
        name: "Alex Example",
        surname: "Example",
        gender: "F",
        branch: "Line A",
        generation: "Gen 1",
        relation: "Root person",
        status: "Proven",
        birth: "12 Mar 1880, Riverport",
        death: "4 Jun 1952, Riverport",
        burial: "Riverport Cemetery",
        occupation: "Teacher",
        military: "",
        folder: "P001-Alex-Example",
        biography: "# Alex Example\n\nA fictional biography used to confirm Markdown rendering.\n\n- Taught in Riverport\n",
        sources: "Town register, 1880.\n",
        living: false,
        files: []
      },
      {
        id: "P002",
        name: "Blair Sample",
        surname: "Sample",
        gender: "M",
        branch: "Line B",
        generation: "Gen 1",
        relation: "Spouse of root person",
        status: "Likely",
        birth: "2 Feb 1878, Hilltown",
        death: "9 Sep 1949, Hilltown",
        occupation: "Carpenter",
        military: "Home guard",
        folder: "P002-Blair-Sample",
        biography: "",
        sources: "",
        living: false,
        files: []
      },
      {
        id: "P003",
        name: "Casey Example",
        surname: "Example",
        gender: "M",
        branch: "Line A",
        generation: "Gen 2",
        relation: "Parent",
        status: "Unknown",
        birth: "1851",
        death: "1910",
        folder: "P003-Casey-Example",
        biography: "",
        sources: "",
        living: false,
        files: []
      }
    ],
    families: [
      { id: "F001", husband: "P002", wife: "P001", children: [], date: "1901", place: "Riverport", note: "" },
      { id: "F002", husband: "P003", wife: null, children: ["P001"], date: "", place: "", note: "" }
    ]
  };

  write(join(fixture, "site", "data.js"),
    "// Synthetic fixture for automated checks. Do not edit by hand.\nwindow.FAMILY_TREE_DATA = " +
    JSON.stringify(data) + ";\n");
  write(join(fixture, "manifest.json"), JSON.stringify({ people: data.people.map((p) => ({ id: p.id, folder: p.folder, name: p.name })) }, null, 2));
  write(join(fixture, "P001-Alex-Example", "biography.md"), data.people[0].biography);
  write(join(fixture, "P001-Alex-Example", "sources.md"), data.people[0].sources);
  write(join(fixture, "P001-Alex-Example", "portrait.png"), TINY_PNG);
  write(join(fixture, "P001-Alex-Example", "bio-docs", "note.txt"), "Fictional transcript.\n");
  write(join(fixture, "P002-Blair-Sample", "biography.md"), "");
  write(join(fixture, "example-archive.ged"), "0 HEAD\n1 CHAR UTF-8\n0 @P001@ INDI\n1 NAME Alex /Example/\n0 TRLR\n");
  write(join(work, "standalone-data.js"), readFileSync(join(fixture, "site", "data.js")));

  const zipPath = join(work, "FamilyTree.zip");
  const zipped = spawnSync("python3", ["-c", `
import os, zipfile
root = ${JSON.stringify(fixture)}
out = ${JSON.stringify(zipPath)}
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for dirpath, _, files in os.walk(root):
        for name in files:
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, os.path.dirname(root))
            z.write(full, rel)
`], { encoding: "utf8" });
  if (zipped.status !== 0) throw new Error(zipped.stderr || "zip failed");
  return { zipPath, dataPath: join(work, "standalone-data.js") };
}

function contentType(file) {
  return ({
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
    ".json": "application/json"
  })[extname(file)] || "application/octet-stream";
}

function serveDist() {
  const server = createServer((req, res) => {
    const url = decodeURIComponent((req.url || "/").split("?")[0]);
    let file = join(dist, url === "/" ? "index.html" : url.replace(/^\//, ""));
    if (!file.startsWith(dist)) {
      res.writeHead(403); res.end(); return;
    }
    if (!existsSync(file)) {
      res.writeHead(404); res.end("not found"); return;
    }
    res.writeHead(200, { "content-type": contentType(file) });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function chromePath() {
  const candidates = [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/local/bin/google-chrome"
  ];
  return candidates.find((p) => existsSync(p));
}

async function main() {
  if (!existsSync(join(dist, "index.html"))) {
    throw new Error("dist/ is missing. Run npm run build first.");
  }
  const { zipPath, dataPath } = buildFixture();
  const server = await serveDist();
  const { port } = server.address();
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: "new",
    args: ["--no-sandbox", "--disable-gpu"]
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  const url = "http://127.0.0.1:" + port + "/";
  await page.goto(url, { waitUntil: "networkidle0" });
  await page.waitForSelector(".welcome-card h1");
  const welcome = await page.$eval(".welcome-card h1", (el) => el.textContent);
  if (!/Family Tree Archive Viewer/.test(welcome)) throw new Error("Welcome screen did not render");
  const privacy = await page.$eval(".privacy-note", (el) => el.textContent);
  if (!/stay on this device/i.test(privacy)) throw new Error("Privacy notice missing");

  const zipInput = await page.$("#zipInput");
  await zipInput.uploadFile(zipPath);
  await page.waitForSelector(".hero h2", { timeout: 15000 });
  const title = await page.$eval(".hero h2", (el) => el.textContent);
  if (title !== "Example Family Archive") throw new Error("Overview title mismatch: " + title);
  const pill = await page.$eval(".source-pill .meta", (el) => el.textContent);
  if (!/FamilyTree\.zip/.test(pill)) throw new Error("Source pill missing ZIP name");

  await page.click('[data-nav="#/tree"]');
  await page.waitForSelector(".tree-viewport");
  const treeText = await page.$eval(".tree-stage", (el) => el.textContent);
  if (!/Alex Example/.test(treeText)) throw new Error("Tree did not show root person");
  if (!/Proven/.test(treeText)) throw new Error("Tree missing Proven badge");

  await page.click('[data-nav="#/directory"]');
  await page.waitForSelector(".dir-grid");
  const dir = await page.$eval("main", (el) => el.textContent);
  if (!/Proven/.test(dir) || !/Likely/.test(dir) || !/Unknown/.test(dir)) {
    throw new Error("Directory missing provenance badges");
  }

  await page.click('[data-person="P001"]');
  await page.waitForSelector(".profile-head h2");
  const profile = await page.$eval("main", (el) => el.textContent);
  if (!/Alex Example/.test(profile)) throw new Error("Profile name missing");
  if (!/fictional biography/i.test(profile)) throw new Error("Markdown biography missing");
  if (!/Proven/.test(profile)) throw new Error("Profile provenance badge missing");

  await page.waitForSelector("img[data-media]", { timeout: 10000 });
  await page.waitForFunction(() => {
    const img = document.querySelector("img[data-media]");
    return img && img.src && img.src.startsWith("blob:") && img.naturalWidth > 0;
  }, { timeout: 10000 });

  await page.click('[data-nav="#/timeline"]');
  await page.waitForSelector(".timeline");
  await page.click('[data-nav="#/about"]');
  await page.waitForSelector("[data-ged]");

  await page.click("[data-close]");
  await page.waitForSelector(".welcome-card");
  const dataInput = await page.$("#dataInput");
  await dataInput.uploadFile(dataPath);
  await page.waitForSelector(".hero h2", { timeout: 10000 });
  const again = await page.$eval(".hero h2", (el) => el.textContent);
  if (again !== "Example Family Archive") throw new Error("Standalone data.js failed to load");

  const serious = errors.filter((e) => !/favicon|404/.test(e));
  if (serious.length) throw new Error("Console errors:\n" + serious.join("\n"));

  await browser.close();
  server.close();
  rmSync(work, { recursive: true, force: true });
  console.log("Browser verification passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
