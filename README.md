# All-State audition data

Machine-readable US All-State audition requirements, validated and compiled to a static JSON API.

This site is a **preview**. Schema `$id` values still use the placeholder `https://schema.invalid/`, and the published URLs will change when the permanent domain is set. Do not treat the current GitHub Pages address as stable.

- API index: https://markstimo.github.io/audition-tracker/api/v1/index.json
- Schema version: `0.1.0`
- Preview host cache: `cache-control: max-age=600` (10 minutes), measured on 2026-12-23

Freshness is bounded by that cache lifetime plus build time. This is not a real-time feed.

## How apps consume the index

1. Fetch `/api/v1/index.json`.
2. Follow the relative `links` for the packet schema and vocabularies.
3. For each cycle, compare `bundle_sha256` with the cached bundle. Fetch `bundle_url` only when the hash changes.
4. Inside a bundle, each packet is a resolved audition packet. Compare `packet_sha256` to decide whether to refresh a cached packet.
5. Use `content_sha256` when you only care that a student's required work changed. It ignores display text, verification status, revision history, and provenance.

All URLs in the index are relative to the index itself, so the same files work under a project Pages path or a later custom domain.

### Consumer rules

- Ignore unknown fields.
- Treat enums as open. A later `0.x` release may add values.
- For an unknown requirement `type`, only `id`, `type`, `title`, and `display` are guaranteed. Show `title` and `display`.
- Prefer a candidate `submission` object when the index includes one. Otherwise use the ensemble submission.
- `fed_by` lists packets in another ensemble whose `feeds` includes this one. An oboist browsing orchestra should follow that link to the band packet.
- Show `verification_status`. During the MVP, a merge means the packet is well-formed and sourced, not that a second person checked it.
  - `unverified`: entered, not confirmed against the source
  - `llm_extracted`: drafted from a source, not confirmed by a listed verifier
  - `human_verified`: confirmed by a listed verifier
- `last_source_check` is the last successful source-watch time, or `null` until that workflow has succeeded. Apps can use it to warn that data may be stale.

## Source watch

`.github/workflows/source-watch.yml` runs weekly. It re-fetches the public HTTPS sources already cited under `data/`, checks the region allowlist again after redirects, hashes each response in a temporary folder, and discards the download. Dead links, hash mismatches, stale retrievals, and upcoming-deadline warnings open or update one issue per region. The watch does not rewrite packets and does not publish the API. After a successful run, the next deploy can write that time to `last_source_check`.

Hashes are SHA-256 over RFC 8785 canonical JSON.

## What this repository stores

Citations, book and etude identifiers, measure cuts, tempos, and source URLs. It does not store copyrighted PDFs, scans, photos of music, or engraved excerpts.

MVP states: WV, OH, PA, VA, KY. Seed cycle: 2026-2027. Real state packets are added only from official sources. Synthetic examples live under `fixtures/valid/ZZ/EX`.

## Local commands

```text
npm ci
npm test
npm run lint:schema
npm run lint:forms
npm run validate
npm run build
npm run watch:sources
```

`npm run build` writes `dist/`. Production builds read `data/` only. `--include-fixtures` adds the synthetic region.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Directors can start with [docs/for-directors.md](docs/for-directors.md).

## Licences

- Code: [MIT](LICENSE)
- Data: [CC0 1.0](LICENSE-DATA)
