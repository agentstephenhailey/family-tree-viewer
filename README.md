# Family Tree Archive Viewer

A zero-data, client-side viewer for a local family-tree archive. Open a `FamilyTree` folder or ZIP in the browser and browse people, biographies, photographs, and records. Nothing from the archive is uploaded.

Live site: [https://agentstephenhailey.github.io/family-tree-viewer/](https://agentstephenhailey.github.io/family-tree-viewer/)

This public repository contains **no personal or family data**. The viewer reads `title`, `subtitle`, branch labels, `rootId`, and `spouseRootId` from the archive you open.

## Privacy

- All folders, ZIP files, biographies, and photos are read only in your browser.
- There is no backend, account system, or analytics.
- Closing the archive clears the in-memory view and releases image URLs.
- Chrome and Edge can remember a folder handle in IndexedDB so you can reconnect later. The archive contents themselves are not stored by this site.

## What you can open

The viewer expects a local archive laid out like this:

```text
FamilyTree/
  site/data.js
  manifest.json
  <ID>-<Name>/
    biography.md
    sources.md
    bio-docs/
    photos and scans
  archive.ged
```

Load order:

1. `site/data.js` (or `data.js`), parsed as JSON after removing the `window.FAMILY_TREE_DATA =` wrapper. The viewer never uses `eval`.
2. If `data.js` is missing: `manifest.json` plus each person folder’s `biography.md` and `sources.md`.
3. Photographs, PDFs, and notes are indexed from `<ID>-<Name>/` and `<ID>-<Name>/bio-docs/`.

You can also open a standalone `data.js` or `manifest.json` for tree and text browsing without media.

## How to use it

### Mac (Chrome or Edge)

1. Open the live site.
2. Click **Open FamilyTree Folder** and choose the archive folder.
3. Later visits can use **Reconnect Last Folder**.

Safari and Firefox use a folder-picker fallback.

### Mac, iPad, or iPhone with a ZIP

1. Export or download the `FamilyTree` folder as a ZIP.
2. On iPad or iPhone, keep the ZIP in the Files app.
3. Click **Open FamilyTree ZIP**.

ZIP reading is lazy: the viewer reads tree data first, then extracts a photo or PDF only when you open it. That keeps large archives usable on iPad and iPhone.

### Proton Drive

1. Download the archive folder, or download it as a ZIP.
2. On a computer, open the folder or ZIP in the viewer.
3. On iPad or iPhone, save the ZIP to Files, then use **Open FamilyTree ZIP**.

### iCloud Drive

1. In Files, download the archive so it is available offline.
2. Prefer a ZIP on iPhone and iPad.
3. On a Mac, you can open the downloaded folder directly in Chrome or Edge.

## Views

After an archive loads you can use:

- **Home** — title, subtitle, stats, branch and generation counts, and links to the root person and spouse root
- **Tree** — pan-and-zoom ancestors, descendants, or immediate family, with Proven / Likely / Unknown badges
- **Directory** — search names, surnames, places, occupations, military service, and biographies; filter by branch, generation, proof status, biography, and living/deceased
- **Person profile** — vital facts, family links, Find a Grave links, Markdown biography and sources, and a photo/document gallery
- **Timeline** — births, deaths, and marriages in date order
- **About** — archive date and a download button for any `.ged` file in the loaded folder or ZIP

## Local development

```bash
npm install
npm run dev
```

Production build (relative paths, GitHub Pages ready):

```bash
npm run build
npm run preview
```

The GitHub Actions workflow in `.github/workflows/deploy.yml` builds `dist/` and deploys it to GitHub Pages on pushes to `main`.

## Deploying

1. Push to `main`, or run the **Deploy to GitHub Pages** workflow.
2. In the repository settings, set Pages to use GitHub Actions if it is not already enabled.
3. The site is served from `https://agentstephenhailey.github.io/family-tree-viewer/`.
