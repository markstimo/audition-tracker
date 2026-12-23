import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { REPO_ROOT } from "../scripts/lib/config.mjs";
import { closedValidators, openValidator, PUBLISHED_SCHEMA_PATH } from "../scripts/lib/schemas.mjs";
import { generatePublishedSchema, serialize } from "../scripts/build-schemas.mjs";

const clone = (value) => structuredClone(value);

const SOURCE = { url: "https://example.org/allstate.pdf", kind: "pdf" };

function minimalPacket() {
  const changelog = [{ revision: 1, date: "2026-08-01", kind: "initial", summary: "Initial entry." }];
  const provenance = {
    verification_status: "unverified",
    retrieved_at: "2026-09-15T14:00:00Z",
    sources: [SOURCE],
    source_urls: [SOURCE.url],
  };
  return {
    schema_version: "0.1.0",
    id: "ZZ/EX/2026-2027/concert-band/clarinet",
    fixture: true,
    country: "ZZ",
    region: "EX",
    cycle: "2026-2027",
    ensemble_id: "concert-band",
    ensemble_type: "concert-band",
    level: "high_school",
    status: "published",
    requirements_status: "complete",
    revision: 1,
    changelog,
    ensemble_revision: 1,
    ensemble_changelog: changelog,
    authority: { id: "example-mea", name: "Example Music Educators Association", url: "https://example.org" },
    ensemble: { name: "Example All-State Band" },
    feeds: [],
    candidate: { label: "B-flat Clarinet", instruments: ["clarinet-bb"] },
    pathway: { entry: "direct", stages: [] },
    requirements: [
      {
        id: "etude-1",
        type: "etude",
        title: "Technical etude",
        work: { title: "EXAMPLE Etude Book" },
        cuts_status: "entire",
        display: "Technical etude: EXAMPLE Etude Book, entire.",
      },
    ],
    selection_groups: [],
    submission: {
      formats: ["live_in_person"],
      deadline: null,
      deadline_status: "not_announced",
      timezone: "America/New_York",
    },
    provenance,
    ensemble_provenance: clone(provenance),
    verification_status: "unverified",
  };
}

// The example from plan section 2.6, verbatim apart from the comment line.
const SPEC_EXAMPLE = `
schema_version: "0.1.0"
id: ZZ/EX/2026-2027/concert-band/clarinet
fixture: true
status: published
requirements_status: complete
revision: 2
candidate:
  label: "B-flat Clarinet"
  instruments: [clarinet-bb]
requirements:
  - id: major-scales
    type: scales
    title: "Major scales"
    pitch_reference: written
    items:
      - { scale: major, tonics: [C, Bb, Eb, D, A], octaves: 2 }
      - { scale: major, tonics: [F, G], octaves: 3 }
    tempo: { beat_unit: quarter, bpm: 120, strictness: minimum }
    rhythm_pattern: "quarter on the tonic, eighths between"
    memorized: true
    perform: { mode: choose_n, unit: tonic, count: 2, chosen_by: judge, revealed: in_room }
    weight_percent: 20
  - id: chromatic-scale
    type: scales
    title: "Chromatic scale"
    pitch_reference: written
    items:
      - { scale: chromatic, range: { low: E3, high: G6 }, rhythm_pattern: "sixteenths" }
    tempo: { beat_unit: quarter, bpm: 80, strictness: minimum }
    memorized: true
    perform: { mode: all }
    weight_percent: 10
  - id: etude-1
    type: etude
    title: "Technical etude"
    work: { title: "EXAMPLE Etude Book for Clarinet", composer: "Example, A.", publisher: "Example Press" }
    locator: { number: "12", pages: "14" }
    cuts_status: published
    cuts:
      - { from: { measure: 1 }, to: { measure: 32, beat: 1 } }
    tempo: { beat_unit: dotted_quarter, bpm_min: 60, bpm_max: 72, strictness: range }
    weight_percent: 40
  - id: sight-reading
    type: sight_reading
    title: "Sight-reading"
    study_seconds: 30
    weight_percent: 30
changelog:
  - { revision: 2, date: "2026-09-15", kind: authority_errata, summary: "Etude 1 cut shortened to measure 32.", requirement_ids: [etude-1] }
  - { revision: 1, date: "2026-08-01", kind: initial, summary: "Initial entry." }
provenance:
  verification_status: unverified
  retrieved_at: "2026-09-15T14:00:00Z"
  sources:
    - { url: "https://example.org/allstate/clarinet.pdf", kind: pdf, document_version: "Rev. Sept 15" }
`;

let closed;
let open;

before(async () => {
  closed = await closedValidators();
  open = await openValidator();
});

function assertValid(validate, data, message) {
  const ok = validate(data);
  assert.ok(ok, `${message}: ${JSON.stringify(validate.errors, null, 2)}`);
}

describe("published schema", () => {
  test("is up to date with the source schemas", async () => {
    const committed = await readFile(PUBLISHED_SCHEMA_PATH, "utf8");
    assert.equal(committed, serialize(await generatePublishedSchema()), "run npm run build:schemas");
  });

  test("a minimal resolved packet is valid under both schemas", () => {
    assertValid(closed.packet, minimalPacket(), "closed");
    assertValid(open, minimalPacket(), "open");
  });

  test("accepts an unknown field that the closed schema rejects", () => {
    const packet = { ...minimalPacket(), audition_fee_waiver: true };
    assertValid(open, packet, "open");
    assert.equal(closed.packet(packet), false);
  });

  test("accepts an unknown enum value that the closed schema rejects", () => {
    const packet = { ...minimalPacket(), ensemble_type: "modern-band" };
    assertValid(open, packet, "open");
    assert.equal(closed.packet(packet), false);
  });

  test("accepts an unknown requirement type with only the guaranteed fields", () => {
    const packet = minimalPacket();
    packet.requirements.push({ id: "duet", type: "duet", title: "Duet", display: "Perform a duet." });
    assertValid(open, packet, "open");
    assert.equal(closed.packet(packet), false);
  });

  test("still requires the guaranteed fields on an unknown requirement type", () => {
    const packet = minimalPacket();
    packet.requirements.push({ id: "duet", type: "duet", title: "Duet" });
    assert.equal(open(packet), false);
  });

  test("still enforces known requirement types", () => {
    const packet = minimalPacket();
    delete packet.requirements[0].work;
    assert.equal(open(packet), false);
    assert.equal(closed.packet(packet), false);
  });

  test("rejects malformed dates even though format is only an annotation", () => {
    const noOffset = minimalPacket();
    noOffset.provenance.retrieved_at = "2026-09-15T14:00:00";
    assert.equal(open(noOffset), false);
    const notADay = minimalPacket();
    notADay.changelog[0].date = "2026-02-30";
    assert.equal(closed.packet(notADay), false);
  });
});

describe("source schemas", () => {
  test("accept the plan's section 2.6 example", () => {
    assertValid(closed.candidate, parse(SPEC_EXAMPLE), "candidate");
  });

  test("reject build-generated fields in a candidate file", () => {
    const withDisplay = parse(SPEC_EXAMPLE);
    withDisplay.requirements[0].display = "Two major scales.";
    assert.equal(closed.candidate(withDisplay), false);
    const withUrls = parse(SPEC_EXAMPLE);
    withUrls.provenance.source_urls = [SOURCE.url];
    assert.equal(closed.candidate(withUrls), false);
  });

  test("allow x- extension keys and reject other unknown keys", () => {
    assertValid(closed.candidate, { ...parse(SPEC_EXAMPLE), "x-note": "internal" }, "x- key");
    assert.equal(closed.candidate({ ...parse(SPEC_EXAMPLE), notes: "typo for x-notes" }), false);
  });

  test("allow an emailed source without a URL, but no other kind", () => {
    const emailed = parse(SPEC_EXAMPLE);
    emailed.provenance.sources = [{ kind: "email", received_from_org: "Example Orchestra Association", received_at: "2026-09-07" }];
    assertValid(closed.candidate, emailed, "email source");
    const pdf = parse(SPEC_EXAMPLE);
    pdf.provenance.sources = [{ kind: "pdf" }];
    assert.equal(closed.candidate(pdf), false);
  });

  test("reject a tempo with both an exact value and a range", () => {
    const both = parse(SPEC_EXAMPLE);
    both.requirements[2].tempo.bpm = 66;
    assert.equal(closed.candidate(both), false);
  });
});

describe("vocabulary files", () => {
  for (const [file, kind, key] of [
    ["instruments.yaml", "instruments", "instruments"],
    ["parts.yaml", "parts", "parts"],
    ["voice-parts.yaml", "voiceParts", "voice_parts"],
    ["verifiers.yaml", "verifiers", "verifiers"],
    ["regions.yaml", "regions", "regions"],
  ]) {
    test(`${file} matches its schema and has unique ids`, async () => {
      const data = parse(await readFile(join(REPO_ROOT, "vocab", file), "utf8"));
      assertValid(closed.vocabFile(kind), data, file);
      const ids = data[key].map((entry) => entry.id ?? entry.code);
      assert.equal(new Set(ids).size, ids.length, `duplicate id in ${file}`);
    });
  }
});
