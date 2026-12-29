# Contributing

This repository publishes sourced All-State audition facts. It does not publish music.

## What belongs here

- YAML packets under `data/<COUNTRY>/<REGION>/<CYCLE>/<ensemble>/`
- Citations: title, composer, book, etude number, pages, measure cuts, tempos
- Official source URLs, retrieval times, and optional hashes
- Vocabulary and schema changes, in their own pull requests when they add a source prefix or verifier

## What does not belong here

- PDFs, scans, photos of music, MusicXML, MuseScore, MIDI, or LilyPond
- Invented etudes, cuts, or deadlines
- Contact details

If a field is not in the official source, leave it `not_announced`, `unspecified`, or omitted.

## Verification

Every packet carries `verification_status`:

- `unverified` — transcribed or stubbed, not confirmed
- `llm_extracted` — drafted from a source by extraction
- `human_verified` — a listed verifier compared it with the source

A new source prefix or verifier must land in its own pull request before data can rely on it. CI reads the allowlist and verifier list from the base branch. The first `_region.yaml` for a region may cite the prefixes it introduces, because that file is the allowlist.

## Pull requests

`main` accepts changes only by pull request, and `validate` must pass.

1. Branch from `main`.
2. Edit YAML. Keep files under 64 KB.
3. Run `npm test`, `npm run validate`, and `npm run build`.
4. Open a pull request with the template filled in.
5. Explain any remaining warnings.

A content change to a published candidate or ensemble file bumps that file's `revision` and adds a changelog entry. Packets are not deleted; a removed audition becomes `status: withdrawn`.

The weekly source watch may open a region issue when a cited page is dead, a stored hash no longer matches, a retrieval is stale, or a deadline is near. That issue is a prompt to check the official source. It does not edit packets.

## Directors and educators

You do not need to edit YAML. See [docs/for-directors.md](docs/for-directors.md).
