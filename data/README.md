# Public data sidecars

Sanitized publishable structured YAML data for **1996 Mazda MX-5 Miata** (`miata-1996`),
exported from the private manual authoring project. These files are YAML copies
of public facts; they are not a copy of the private workbench.

## Layout

- `manual.yaml` -- public manual metadata, colour legend, page and reference index
  (source-image pointers and private source bundle fields are omitted).
- `pages/<page-id>.yaml` -- structured page YAMLs with source image fields omitted
  and source paths/filenames scrubbed.
- `links.yaml` -- cross-links between canonical Mitchell primary diagrams and
  LEMON supplement pages.
- `offpage_targets.yaml` -- off-page destination mapping.
- `tap_points.yaml` -- curated canonical-to-physical tap-point index.
- `conflicts.yaml` -- source-conflict register (Mitchell primary authoritative,
  LEMON supplement shown alongside).
- `reference/tables/<table-id>.yaml` -- original structured reference tables.
- `guides/<circuit-id>.yaml` -- published guidance sidecars only. A guidance file
  appears here only when the owner verification gate in `engine.guidance`
  passes for an owner-verified canonical circuit with signed-off guidance;
  unpublished/draft guidance is omitted from the site, this data and the release.

## Provenance and gating

- The private authoring project is the source of truth; the generator never
  copies its working directories, OEM scans, source images, source filenames or
  the private owner verification ledger.
- Paths are scrubbed to neutral placeholders where they appeared in derived
  notes; page trust markers (`verified`, `status`) remain as recorded and are
  not altered by export. No export step verifies a page or signs off guidance.
- Guidance is gated solely by the owner verification ledger; an informational
  `status` field in a guidance file does not decide publication.
- Public pages, search indexes and the release zip are generated from the same
  project inputs; see `site/` for the deployable static site.

## Licensing

Original content and data are licensed CC BY-SA 4.0 (see `../LICENSE-CONTENT`);
the site generator and export tooling are MIT licensed (see `../LICENSE`).
