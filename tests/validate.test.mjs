import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { REPO_ROOT } from "../scripts/lib/config.mjs";
import { findContactDetails } from "../scripts/lib/checks.mjs";
import { changeIssues } from "../scripts/lib/changes.mjs";
import { loadDataRoot } from "../scripts/lib/load.mjs";
import { validateTarget } from "../scripts/lib/rules.mjs";
import { checkApiOutput, checkIndexHashes, checkNoFixtures, checkPublishedSchema, checkReproducible } from "../scripts/lib/build-checks.mjs";
import { contentSha256, packetSha256, sha256Hex } from "../scripts/lib/hash.mjs";
import { generatePublishedSchema, serialize } from "../scripts/build-schemas.mjs";
import { PUBLISHED_SCHEMA_PATH } from "../scripts/lib/schemas.mjs";

const INVALID = join(REPO_ROOT, "fixtures", "invalid");

const REQUIRED_CODES = [
  "E101", "E102", "E103", "E104", "E105", "E106", "E107",
  "E201", "E202", "E203", "E204", "E205", "E206",
  "E301", "E302", "E303", "E304", "E305", "E306",
  "E401", "E402", "E403", "E404", "E405", "E406", "E407", "E408",
  "E501", "E502", "E503", "E504", "E505", "E506",
  "E601", "E602", "E603", "E605",
  "E701", "E702", "E703", "E704", "E705",
  "W801", "W802", "W803", "W804", "W805", "W806", "W807", "W808",
];

function uniqueCodes(issues) {
  return [...new Set(issues.map((issue) => issue.code))].sort();
}

async function releaseTexts(dir) {
  const root = join(dir, "schemas", "releases");
  const files = [];
  async function walk(current, prefix) {
    let entries = [];
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const next = join(current, entry.name);
      const rel = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(next, rel);
      else files.push(rel);
    }
  }
  await walk(root, "schemas/releases");
  const text = {};
  for (const rel of files) text[rel] = await readFile(join(dir, rel), "utf8");
  files.text = text;
  return files;
}

describe("invalid fixtures", () => {
  test("each case raises exactly its expected codes", async () => {
    const names = (await readdir(INVALID)).sort();
    assert.ok(names.length > 0);
    const seen = new Set();
    for (const name of names) {
      const expected = JSON.parse(await readFile(join(INVALID, name, "expected.json"), "utf8"));
      let codes;
      if (expected.change) {
        const beforeDir = join(INVALID, name, "before");
        const afterDir = join(INVALID, name, "after");
        const before = await loadDataRoot(beforeDir);
        const after = await loadDataRoot(afterDir);
        const options = expected.releases
          ? { releasesBefore: await releaseTexts(beforeDir), releasesAfter: await releaseTexts(afterDir) }
          : {};
        codes = uniqueCodes(changeIssues(before, after, options));
      } else {
        const result = await validateTarget(join(INVALID, name), { now: new Date(expected.now) });
        codes = uniqueCodes(result.issues);
      }
      assert.deepEqual(codes, [...expected.codes].sort(), name);
      for (const code of expected.codes) seen.add(code);
    }
    const missing = REQUIRED_CODES.filter((code) => !seen.has(code) && !["E407", "E408", "E701", "E702", "E703", "E704", "E705"].includes(code));
    assert.deepEqual(missing, []);
  });
});

describe("unit-tested codes", () => {
  test("E407 rejects a verifier who is not listed for the scope", async () => {
    const result = await validateTarget(join(REPO_ROOT, "fixtures", "valid"), {
      now: new Date("2026-11-02T12:00:00Z"),
      verifiers: [],
    });
    assert.equal(result.issues.some((issue) => issue.code === "E407"), false);

    const { mkdtemp, cp, readFile: read, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "audition-e407-"));
    await cp(join(REPO_ROOT, "fixtures", "valid"), dir, { recursive: true });
    const path = join(dir, "ZZ/EX/2026-2027/concert-band/clarinet.yaml");
    const text = await read(path, "utf8");
    await writeFile(
      path,
      text.replace(
        "verification_status: unverified",
        "verification_status: human_verified\n  verified_by: nobody\n  verified_at: \"2026-09-16T12:00:00Z\"\n  verified_via: email\n  independent_review: false",
      ),
    );
    try {
      const broken = await validateTarget(dir, { now: new Date("2026-11-02T12:00:00Z"), verifiers: [] });
      assert.ok(broken.issues.some((issue) => issue.code === "E407"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("E408 finds an email address and a phone number", () => {
    assert.deepEqual(findContactDetails("write to director@example.org"), ["email address"]);
    assert.deepEqual(findContactDetails("call 304-555-0100"), ["phone number"]);
    assert.deepEqual(findContactDetails("measures 1 to 32, retrieved 2026-09-15"), []);
  });

  test("E701 through E705 report build failures", async () => {
    const schema = { type: "object", required: ["api"], properties: { api: { const: "v1" } } };
    assert.equal(checkApiOutput({ index: { api: "v1" } }, { index: schema }).length, 0);
    assert.equal(checkApiOutput({ index: {} }, { index: schema })[0].code, "E701");
    assert.equal(checkReproducible("a", "a").length, 0);
    assert.equal(checkReproducible("a", "b")[0].code, "E702");

    const packet = { id: "ZZ/EX/2026-2027/concert-band/clarinet", requirements: [], revision: 1, changelog: [], provenance: {} };
    const bundle = { packets: [packet] };
    const bundleText = JSON.stringify(bundle);
    const index = {
      regions: [{
        country: "ZZ",
        cycles: [{
          bundle_url: "bundles/ZZ/EX/2026-2027.json",
          bundle_sha256: sha256Hex(bundleText),
          ensembles: [{ candidates: [{ id: packet.id, packet_sha256: packetSha256(packet), content_sha256: contentSha256(packet) }] }],
        }],
      }],
    };
    assert.equal(checkIndexHashes(index, { "bundles/ZZ/EX/2026-2027.json": bundleText }).length, 0);
    index.regions[0].cycles[0].ensembles[0].candidates[0].packet_sha256 = "0".repeat(64);
    assert.equal(checkIndexHashes(index, { "bundles/ZZ/EX/2026-2027.json": bundleText })[0].code, "E703");

    assert.equal(checkNoFixtures({ regions: [{ country: "US", cycles: [] }] }).length, 0);
    assert.equal(checkNoFixtures({ regions: [{ country: "ZZ", cycles: [] }] })[0].code, "E704");

    const generated = serialize(await generatePublishedSchema());
    assert.equal((await checkPublishedSchema(PUBLISHED_SCHEMA_PATH, generated)).length, 0);
    assert.equal((await checkPublishedSchema(PUBLISHED_SCHEMA_PATH, generated + "\n"))[0].code, "E705");
  });
});

describe("validator command", () => {
  test("a single invalid case exits 1", () => {
    const result = spawnSync(process.execPath, ["scripts/validate.mjs", "fixtures/invalid/E202--duplicate-violin"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
  });

  test("a missing --changed-since ref exits 2", () => {
    const result = spawnSync(process.execPath, ["scripts/validate.mjs", "data", "--changed-since=no-such-ref"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.equal(result.status, 2);
  });

  test("a new region file may cite the prefixes it introduces", () => {
    const tracked = spawnSync("git", ["ls-files", "--error-unmatch", "data/US/WV/_region.yaml"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    let base = "HEAD";
    if (tracked.status === 0) {
      const added = spawnSync(
        "git",
        ["log", "--diff-filter=A", "--format=%H", "--", "data/US/WV/_region.yaml"],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );
      const first = added.stdout.trim().split("\n").filter(Boolean).at(-1);
      base = `${first}^`;
    }
    const result = spawnSync(process.execPath, ["scripts/validate.mjs", "data", `--changed-since=${base}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });

  test("strict mode promotes a stale-retrieval warning", () => {
    const plain = spawnSync(
      process.execPath,
      ["scripts/validate.mjs", "fixtures/invalid/W801--stale-retrieval", "--now=2026-09-16T12:00:00Z"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    const strict = spawnSync(
      process.execPath,
      ["scripts/validate.mjs", "fixtures/invalid/W801--stale-retrieval", "--now=2026-09-16T12:00:00Z", "--strict"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    assert.equal(plain.status, 0);
    assert.equal(strict.status, 1);
  });
});
