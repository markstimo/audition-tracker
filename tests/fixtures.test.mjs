import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "../scripts/lib/config.mjs";
import { loadSourceSchemas } from "../scripts/lib/schemas.mjs";
import { validateTarget } from "../scripts/lib/rules.mjs";

const VALID = join(REPO_ROOT, "fixtures", "valid");

let result;
let byId;

before(async () => {
  result = await validateTarget(VALID);
  byId = new Map(result.packets.map(({ packet }) => [packet.id.split("/").slice(3).join("/"), packet]));
});

describe("valid fixtures", () => {
  test("validate with no errors", () => {
    assert.deepEqual(result.issues.filter((issue) => issue.level === "error"), []);
    assert.equal(result.packets.length, 9);
  });

  test("use every requirement type at least once", async () => {
    const { defs } = await loadSourceSchemas();
    const used = new Set(result.packets.flatMap(({ packet }) => packet.requirements.map((r) => r.type)));
    const missing = defs.$defs.requirementType.enum.filter((type) => !used.has(type));
    assert.deepEqual(missing, []);
  });

  test("cover every ensemble type except other, and two ensembles of one type", () => {
    const types = new Set([...byId.values()].map((p) => p.ensemble_type));
    assert.deepEqual([...types].sort(), ["choir", "concert-band", "jazz-band", "orchestra"]);
    const bandEnsembles = new Set([...byId.values()].filter((p) => p.ensemble_type === "concert-band").map((p) => p.ensemble_id));
    assert.deepEqual([...bandEnsembles].sort(), ["concert-band", "wind-ensemble"]);
  });

  test("cover the structural edge cases from the plan", () => {
    assert.deepEqual(byId.get("concert-band/oboe").feeds, ["orchestra"], "candidate feeds override");
    assert.equal(byId.get("concert-band/percussion").selection_groups[0].options[1].length, 2, "bundled option");
    assert.ok(byId.get("concert-band/percussion").equipment, "equipment");
    assert.deepEqual(
      [byId.get("orchestra/violin-1").candidate.part, byId.get("orchestra/violin-2").candidate.part],
      ["violin-1", "violin-2"],
      "parts on one instrument",
    );
    assert.deepEqual(byId.get("orchestra/violin-2").submission.formats, ["recorded_audio"], "submission override");
    assert.deepEqual(byId.get("orchestra/violin-1").submission.formats, ["live_in_person"], "inherited submission");
    assert.equal(byId.get("choir/soprano-1").rotation.length, 4, "rotation length from _region.yaml");
    assert.deepEqual(byId.get("choir/soprano-1").provenance.source_urls, [], "email source has no URL");
    assert.equal(byId.get("wind-ensemble/flute").requirements_status, "not_announced");
    const tenor = byId.get("jazz-band/saxophone-tenor");
    assert.equal(tenor.submission.backing_track.policy, "prohibited");
    assert.equal(tenor.requirements.find((r) => r.id === "improvisation").backing_track.policy, "required");
  });

  test("generate readable display text", () => {
    const display = (id, requirementId) => byId.get(id).requirements.find((r) => r.id === requirementId).display;
    assert.match(display("concert-band/clarinet", "major-scales"), /2 octaves; and major scales on F and G/);
    assert.match(display("orchestra/violin-1", "scales"), /Perform one of G, A, Bb, C or D, chosen by a random draw/);
    assert.equal(
      display("jazz-band/saxophone-tenor", "etude-1"),
      "EXAMPLE Jazz Etude in Swing by Example, F.: from m. 1 to m. 56. Tempo quarter = 160. Backing track required: Example Play-Along, track 3.",
    );
  });
});

describe("validator catches broken copies", () => {
  async function brokenCopy(mutate) {
    const dir = await mkdtemp(join(tmpdir(), "audition-fixtures-"));
    await cp(VALID, dir, { recursive: true });
    await mutate(dir);
    try {
      return (await validateTarget(dir)).issues.filter((issue) => issue.level === "error").map((issue) => issue.code);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  const clarinet = (dir) => join(dir, "ZZ/EX/2026-2027/concert-band/clarinet.yaml");
  const edit = async (path, from, to) => {
    const text = await readFile(path, "utf8");
    assert.ok(text.includes(from), `fixture text not found: ${from}`);
    await writeFile(path, text.replace(from, to));
  };

  test("E101 for a duplicate key", async () => {
    const codes = await brokenCopy((dir) => edit(clarinet(dir), "revision: 2\n", "revision: 2\nrevision: 3\n"));
    assert.deepEqual(codes, ["E101"]);
  });

  test("E101 for an anchor", async () => {
    const codes = await brokenCopy((dir) => edit(clarinet(dir), "label: \"B-flat Clarinet\"", "label: &name \"B-flat Clarinet\""));
    assert.deepEqual(codes, ["E101"]);
  });

  test("E102 for a misspelled key", async () => {
    const codes = await brokenCopy((dir) => edit(clarinet(dir), "    memorized: true\n    perform: { mode: all }", "    memorised: true\n    perform: { mode: all }"));
    assert.deepEqual(codes, ["E102"]);
  });

  test("E103 for a candidate without _ensemble.yaml", async () => {
    const codes = await brokenCopy((dir) => rm(join(dir, "ZZ/EX/2026-2027/orchestra/_ensemble.yaml")));
    assert.deepEqual(codes, ["E205", "E103", "E103"]);
  });

  test("E104 for an id that does not match the path", async () => {
    const codes = await brokenCopy((dir) => edit(clarinet(dir), "concert-band/clarinet\n", "concert-band/clarinet-bb\n"));
    assert.deepEqual(codes, ["E104"]);
  });

  test("E204 for an undefined rotation scheme", async () => {
    const codes = await brokenCopy((dir) => edit(join(dir, "ZZ/EX/2026-2027/choir/soprano-1.yaml"), "scheme: example-choir-4yr", "scheme: example-choir-5yr"));
    assert.deepEqual(codes, ["E204"]);
  });

  test("E205 for an unknown authority", async () => {
    const codes = await brokenCopy((dir) => edit(join(dir, "ZZ/EX/2026-2027/choir/_ensemble.yaml"), "authority: example-cda", "authority: example-vcda"));
    assert.deepEqual(codes, ["E205"]);
  });
});
