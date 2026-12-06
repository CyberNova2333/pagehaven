# Cross-Module Interactions & Extension FAQ

Pagehaven prevents version drift across static pages, R2 objects, and browser SQLite queries through explicit build fingerprints and clean package boundaries.

## Anti-Drift Handoff Chain

1. **`@gallery/platform` → `generated/`**: `build:config` validates `site.config.yaml` and synchronizes platform files (`pnpm run check` fails if committed generated templates drift).
2. **`build:manifest` → `out/manifest.json`**: Computes `sourceSha256 = galleryFingerprint(gallery)` over all series, issues, chapters, pages, and text boxes with `db: null`.
3. **`build:db` → `@gallery/core/db`**: Reloads `manifest.json`, verifies live fingerprint match, builds `gallery-<version>.sqlite` (`FTS5 trigram`) and 64 KiB `.chunks.json`, and patches only `manifest.db`.
4. **`build:site` → `@gallery/site`**: Verifies matching `version`, `site.domain`, and `sourceSha256` before writing `packages/site/src/generated/` (`gallery.json`, `site-config.json`, chapter `text/*.json`) and running `astro build`.
5. **`publish:r2` → `deploy:*` → `release:activate`**: Uploads immutable `img/*`, `db/gallery-<version>.sqlite`, and `manifest-<version>.json`; deploys proof-checked static sites bound to that fixed `gallery.searchDb`; atomically updates shared `manifest.json` via `If-Match: <etag>` only when all targets report matching `(version, fingerprint)` receipts.

## Runtime Module Coordination

### Lazy Pinned Search Loading

On `/search/`, title, author and tag filters use the catalog index. Dialogue search loads resources on demand.

- If `chapters === 0` or `withText === 0 || boxes === 0`, renders an empty-state message with zero DB downloads;
- If folded, lowercased input has fewer than two Unicode code points, the form shows a local hint.
- The first valid query loads the SQLite runtime and OpenCC dictionary, then searches the version pinned by `config.db.release`. Whole-file downloads verify the database digest. Range reads verify the chunk manifest and each block SQLite reads.
- When `features.rag` is `true`, `/search/#rag` dynamically loads the workbench module only when switching to the Story RAG tab (enabled for both dialogue-bearing catalogs and `annotatedPages`-only visual archives), adding zero initial-load payload to plain dialogue search.

### Mobile Controls and the Shared Reading Core

`features.mobile_reader` is enabled by default. Set it to `false` to use the standard interface. The mobile module loads on demand when the viewport is at most 64rem wide and the primary input is coarse or cannot hover. Narrow desktop windows retain desktop controls; without JavaScript, the complete chapter remains readable.

| Mobile action | Result |
| --- | --- |
| Tap the center or page badge | The center toggles the controls; the page badge opens them. Chapter list, search, bookmarks, text selection and settings are at the bottom |
| In paginated modes, tap a page edge or swipe horizontally | Turn in the configured LTR / RTL direction; previous/next buttons follow chapter order |
| Double-tap a paginated image | Toggle 2× image zoom; drag the enlarged image without turning pages |
| Pinch or scroll a long strip | Keep native browser zoom and scrolling; after native zoom, pan in either direction without turning pages |
| Enable text selection | Activate dialogue selection and copying; exit to restore canvas gestures |
| Drag the page slider | Preview while dragging and navigate on release; cancellation preserves the reading position |
| Choose double-page on a narrow screen | Temporarily display one page below 800px; restore two pages at wider sizes without changing the saved preference or exact target page |

The mobile layer uses the existing controller, bookmark editor, URL and progress store. Closing a bookmark panel preserves its draft and target page. Page exit closes temporary panels and cancels unfinished gestures; a cached return reuses the reader. A delayed layout change captures the current long-image position before changing the document, then restores that position. An unfinished restoration is rescheduled with its original target. If native browser zoom is active in long-strip mode, the interface handoff waits until the original scale is restored; zoom and panning remain with the browser. The optional enhanced viewer takes exclusive input ownership when active.

### Standard Reader vs Opt-In `@yui540/comimi` Enhancement

`EnhancedReader` (`features.comimi_reader`) delegates URL hashes (`#p<n>`, `#p<n>b<i>`), progress persistence, bookmarks (`gallery:favorites:*`), and long-strip/text-layer accuracy back to `reader.galleryReader`. Entering long-strip mode, checking "show text", or landing on a `#p<n>b<i>` search anchor automatically pauses the enhanced viewer and restores it cleanly when leaving those modes.

### Theme & Color-Scheme Synchronization

`Base.astro` runs `initializeColorScheme` inline before first paint to resolve `system` / `light` / `dark` and emit `pagehaven:color-scheme-change`. `day-night-control.js` binds the interactive day-night widget to that shared state store without hiding the fallback three-state radio control.

## Extension FAQ

**Can I use `node:fs` or `node:path` in `@gallery/core` or `@gallery/search`?**
No. `scripts/check.mjs` strictly forbids `node:*` imports in `packages/core/`, `packages/search/`, and `packages/site/`. Keep filesystem/CLI code in `scripts/` or `packages/platform/`.

**How do I customize colors and headings safely?**
Set `appearance.theme` (`paper`, `ocean`, `plum`), hex `accent`, and `font` (`sans` or `serif`) in `site.config.yaml` or via `pnpm run customize`. `site-appearance.js` auto-computes WCAG contrast (`>= 4.5`) for links and foreground button text.

**How do I enable Range-based SQLite paging?**
Enable `features.range_search` in `site.config.yaml` and rebuild to read verified SQLite blocks on demand in a dedicated worker. The CDN must serve 206 responses and expose `Content-Range` to cross-origin clients.
