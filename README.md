# Gyatt-O-Schem public site -- 1996 Mazda MX-5 Miata

Generated public publication target for the **1996 Mazda MX-5 Miata** (`miata-1996`)
wiring-diagram manual.

- Live site (landing page): <https://gyatto.com/>
- Manual home (search-first): <https://gyatto.com/miata-1996/>
- Release downloads: <https://gyatto.com/miata-1996/downloads/>
- Current release: `2026-12-28-d93543fb5dd4` (2026-12-28)
- Artifact: [`miata-1996-wiring-2026-12-28-d93543fb5dd4.zip`](https://gyatto.com/releases/miata-1996-wiring-2026-12-28-d93543fb5dd4.zip) (SHA-256 `47392656dd347f68ab257a6bc5af145191a66bc6900e158a6cb33c15947ace19`)

## What this is

Gyatt-O-Schem turns vehicle service-manual wiring diagrams into AI-readable,
human-readable structured YAML with redrawn interactive diagrams. This
repository publishes only the generated public output: the static site, the
versioned offline+LLM release archive, sanitized public YAML data, and the
GitHub Pages deployment workflow.

**Source of truth:** the private authoring project (and its pack tooling) is
the source of truth. Generated files in this repository are written by
`python -m engine.publish export`; do not hand-edit them because they are
replaced on the next export. The private project contains OEM scans, source
images, working notes and the owner verification ledger; none of those are
published here.

**No OEM scans or images:** this repository and the generated site contain no
OEM service-manual scans, page images, source image files or private workbench
assets. Only original structured content, redrawn SVG diagrams, sanitized YAML
data and generated HTML/JSON/CSS/JS are published.

## Repository layout

- `site/` -- the GitHub Pages artifact root. Upload this directory as the Pages
  artifact; it contains:
  - `index.html` -- root landing page listing manuals;
  - `miata-1996/` -- manual home, search, circuit/supplement pages, reference
    tables, guidance (published only), and `downloads/`;
  - `assets/sitegen/` -- static CSS/JS runtime assets;
  - `releases/miata-1996-wiring-2026-12-28-d93543fb5dd4.zip` and its `.sha256` sidecar;
  - `version.txt` and `release.json` -- release markers;
  - `CNAME` -- custom domain `gyatto.com`;
  - `.nojekyll` -- serve generated files without Jekyll processing.
- `data/` -- sanitized publishable structured YAML sidecars (`manual.yaml`,
  `pages/`, `links.yaml`, `offpage_targets.yaml`, `tap_points.yaml`,
  `conflicts.yaml`, `reference/tables/`, and published-only `guides/`). See
  `data/README.md` for gating and provenance.
- `.github/workflows/pages.yml` -- GitHub Actions workflow that validates the
  required built files, configures Pages, uploads `site/` and deploys it to the
  `github-pages` environment on pushes to `main` (or manual dispatch).
- `LICENSE` -- MIT license for code/tooling.
- `LICENSE-CONTENT` -- CC BY-SA 4.0 notice for original content/data.
- `NO-SCANS.md` -- no-OEM-scans policy statement.

## Deployment

Pushing to `main` triggers the Pages workflow. It checks that the required
built files exist (`site/index.html`, `site/CNAME`, `site/miata-1996/index.html`,
`site/miata-1996/downloads/index.html`, the release archive and checksum
sidecar), then deploys `site/` to GitHub Pages. The custom domain is
`gyatto.com`; see the pack repository's deploy documentation for the initial
GitHub Pages setup and Cloudflare DNS records.

## Corrections

Report a correction or missing detail through the pre-filled GitHub issue
links on each page (they open an issue on
<https://github.com/Scotty-Pierce117/Gyatt-O-Schem-site/issues/new>). Issue links include the page title, page id, page
URL and source label.

## Release downloads

Each export publishes one versioned release zip containing the offline static
site plus the LLM bundle (Markdown guides, structured page data, reference/
tap-point/conflict data, schemas, and `SKILL.md`/`AGENTS.md`). Download it from
<https://gyatto.com/miata-1996/downloads/> or directly at <https://gyatto.com/releases/miata-1996-wiring-2026-12-28-d93543fb5dd4.zip>; verify it against the
adjacent SHA-256 sidecar.

Previous releases remain available in this repository's git history and at the
Downloads page restored by the corresponding revert commit.

## Licenses

- **MIT** -- original tooling/code; see [LICENSE](LICENSE).
- **CC BY-SA 4.0** -- original diagrams, guides, data and other content; see
  [LICENSE-CONTENT](LICENSE-CONTENT) and
  <https://creativecommons.org/licenses/by-sa/4.0/>.

Rights clearance for underlying OEM material is handled externally and is out
of scope for this repository.
