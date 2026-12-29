import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { REPO_ROOT } from "../scripts/lib/config.mjs";

const GOLDEN = join(REPO_ROOT, "tests", "golden");
const FIXED = [
  "--include-fixtures",
  "--generated-at=2026-12-23T17:00:00Z",
  "--commit=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
];

async function walk(dir, prefix = "") {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full, rel)));
    else files.push(rel);
  }
  return files;
}

function build(args) {
  return spawnSync(process.execPath, ["scripts/build.mjs", ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
}

describe("build", () => {
  test("matches tests/golden and keeps bundles stable when only commit and generated-at change", async () => {
    const first = await mkdtemp(join(tmpdir(), "audition-build-a-"));
    const second = await mkdtemp(join(tmpdir(), "audition-build-b-"));
    try {
      const built = build([...FIXED, `--out=${first}`]);
      assert.equal(built.status, 0, built.stderr);

      const goldenFiles = await walk(GOLDEN);
      const builtFiles = await walk(first);
      assert.deepEqual(builtFiles, goldenFiles);
      for (const rel of goldenFiles) {
        assert.equal(await readFile(join(first, rel), "utf8"), await readFile(join(GOLDEN, rel), "utf8"), rel);
      }

      const rebuilt = build([
        "--include-fixtures",
        "--generated-at=2026-12-24T00:00:00Z",
        "--commit=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        `--out=${second}`,
      ]);
      assert.equal(rebuilt.status, 0, rebuilt.stderr);

      const firstBundles = (await walk(join(first, "api", "v1", "bundles"))).map((rel) => `api/v1/bundles/${rel}`);
      for (const rel of firstBundles) {
        assert.equal(await readFile(join(first, rel), "utf8"), await readFile(join(second, rel), "utf8"), rel);
      }

      const firstIndex = JSON.parse(await readFile(join(first, "api/v1/index.json"), "utf8"));
      const secondIndex = JSON.parse(await readFile(join(second, "api/v1/index.json"), "utf8"));
      assert.notEqual(firstIndex.generated_at, secondIndex.generated_at);
      assert.notEqual(firstIndex.source_commit, secondIndex.source_commit);
      const firstFixture = firstIndex.regions.find((region) => region.country === "ZZ" && region.region === "EX");
      const secondFixture = secondIndex.regions.find((region) => region.country === "ZZ" && region.region === "EX");
      assert.equal(firstFixture.cycles[0].bundle_sha256, secondFixture.cycles[0].bundle_sha256);
    } finally {
      await rm(first, { recursive: true, force: true });
      await rm(second, { recursive: true, force: true });
    }
  });

  test("a production build omits fixture regions", async () => {
    const out = await mkdtemp(join(tmpdir(), "audition-build-prod-"));
    try {
      const built = build([
        "--generated-at=2026-12-23T17:00:00Z",
        "--commit=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        `--out=${out}`,
      ]);
      assert.equal(built.status, 0, built.stderr);
      const index = JSON.parse(await readFile(join(out, "api/v1/index.json"), "utf8"));
      assert.deepEqual(index.regions.map((region) => region.region), ["KY", "OH", "PA", "VA", "WV"]);
      const westVirginia = index.regions.find((region) => region.region === "WV");
      assert.equal(westVirginia.cycles[0].cycle, "2026-2027");
      assert.ok(westVirginia.cycles[0].packet_count >= 2);
      assert.ok(index.regions.filter((region) => region.region !== "WV").every((region) => region.cycles.length === 0));
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });
});
