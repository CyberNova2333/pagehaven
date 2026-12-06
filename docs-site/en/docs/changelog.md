# Changelog, Migrations & Architecture Decisions

Summary of breaking changes, migration steps, and durable Architecture Decision Records (grounded in `docs/ARCHITECTURE.md` and `repo-docs/change-log.md`).

## Breaking Changes & Migration Guides

### 1. Workspace Migration to `pnpm` & Astro 7.4.12

- **Change**: Root workspace now targets `pnpm >=10.0.0` (`pnpm@12.6.0`) and `Node.js >=22.19.0`, linking internal `@gallery/*` packages via `workspace:*`. `@gallery/site` resolves Astro **7.4.12** directly while `pnpm-workspace.yaml` removes unused `astro>sharp` (LGPL libvips).
- **Migration Actions**:
  - Replace npm `--workspace` flags with `pnpm --filter @gallery/site run preview` (or `dev`).
  - Deployment CLIs run through `scripts/lib/pnpm-runner.mjs` using explicit `pnpm --package=<pkg>@<ver> dlx` invocations.
  - Update docs dependencies separately via `pnpm --dir docs-site install --frozen-lockfile`.

### 2. Four-Target Static Matrix & Three-Phase Immutable Release

- **Change**: Default `--target all` now deploys `edgeone`, `esa`, `github`, and `workers` (legacy Cloudflare Pages remains standalone as `cloudflare`). Releases split into `publish:r2` → `release:prepare` → `deploy:<target>` → `release:activate`.
- **Rationale**:
  - **ESA 1,999 App File Guard**: ESA caps total files at 2,000 (1,024,000,000 B); reserving 1 file (4,096 B) for per-deploy random proof lowers safe application caps to **1,999** on ESA and **17,999** on Workers.
  - **Zero Partial Rollouts**: Each build pins its own `gallery.searchDb`; shared `manifest.json` moves conditionally via `If-Match` only after all targets verify matching `(version, fingerprint)` proofs.

### 3. Search Fallback, Coverage Gate & OCR Review Gate

- **Change**: `@gallery/search` serves live search via SHA-256-verified whole-DB downloads (`whole_download_max_bytes: 31457280`), skips network downloads when `coverage` shows zero text or queries are `< 2` chars, and requires explicit `--accept-reviewed` promotion for `ingest:ocr` drafts.
- **Migration Reminder**: Keep `db.page_size` and `search.request_chunk_size` equal when customizing `site.config.yaml` and rebuild after enabling `features.range_search` to pin the chunk manifest digest.

### 4. Template Reset, Feature Toggles & Enterprise Appearance

- **Change**: Sample copyrighted works were removed in favor of an empty template catalog with placeholder domains (`gallery.example.org`, `images.example.org`). `features.comimi_reader` defaults to `false`, preserving the standard reader as fallback for long-strip, text overlays, and `#p<n>b<i>` links. Built-in presets (`paper`, `ocean`, `plum`) now share Enterprise Brand Blue (`#0c5cab` / `#0a4a8a`), zero shadows, bundled `IBM Plex Sans`, and reduced-motion-safe Anime.js transitions.

### 5. Opt-In Pure-Static Story RAG, Visual Annotations & Edge Shell (P0–P3)

- **Change**: Added three default-`false` flags (`features.rag`, `features.semantic_search`, `features.rag_function`), preserving zero extra `dist/` bytes when off while unlocking progressive Story RAG when enabled:
  1. **P0 Pure-Static Lexical Story Workbench**: Lazy-loads `/search/#rag` via Vite aliases, reuses `gallery.sqlite` windows with local-progress spoiler gating, zero-cost Copy Prompt, and client BYOK streaming citations;
  2. **P1 Binary Vector & RRF Fusion**: `build:rag` writes 80-byte-header `PHRG v1` indexes (`Flat-SQ8` / `IVF-SQ8`) + `.chunks.json` uploaded to R2 for Range-based fusion, blocked from `dist/`;
  3. **Phase 2 Visual Scene Annotations**: Adds `data/annotations/` schemas, the two-step `ingest:annotations` human review gate, conditional `annotations`/`annotations_fts` tables for silent-panel `#p<n>` citations, and `customize` toggles;
  4. **Phase 3 Optional Workers AI Edge Shell**: Injects stateless `POST /api/rag/{embed,answer}` (`env.AI`) only for `workers` when `features.rag_function: true`, with session-latched fallback back to browser execution.
- **Migration Impact**: Non-breaking by default; enabling semantic search simply relies on standard `pnpm run build` (now running `build:rag`) and `publish:r2`.

## Architecture Decision Records (Summary)

| Decision | Chosen Approach | Rejected Alternative & Rationale |
| --- | --- | --- |
| **Per-Chapter HTML** | Single static HTML containing all pages & overlays per chapter | Rejected one HTML per page: exceeds ESA (2k) and Workers (18k) file limits on multi-thousand-page archives |
| **Idempotent Text Normalization** | `NFKC → strip → NFKC → opencc-js/t2cn → lowercase`, preserving unassigned `Cn` | Rejected OpenCC-before-NFKC (misses Kangxi radicals) and 1.2 MB bidirectional dictionaries |
| **Scalable Chapter TOC & Scroll** | Lazy `/index/<series>.json` paginated at 100 chapters/group + binary search scroll offsets | Rejected embedding 10k+ chapter lists in every HTML or O(n) scroll frame DOM reads |
| **Isolated Docs Workspace** | Standalone `docs-site/package.json` & manual-only `docs-pages.yml` trigger | Prevents VitePress dependencies from polluting business security audits or auto-publishing drafts on push |
| **Opt-In Story RAG & Zero-Footprint Toggles** | Build-time Vite alias tree-shaking, `PHRG v1` Range vectors + local SQLite fusion + stateless Workers AI fallback shell | Avoids bundling heavyweight ML runtimes, running server vector DBs, or storing shared user LLM keys on the platform |
