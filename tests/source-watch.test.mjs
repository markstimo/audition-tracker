import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "../scripts/lib/config.mjs";
import {
  collectWatchTargets,
  digestFor,
  fetchAllowlisted,
  hashBytes,
  issueTitle,
  matchesAllowlist,
  normalizeText,
  publicUrl,
  renderIssueBody,
  runSourceWatch,
  syncRegionIssues,
  watchSource,
} from "../scripts/lib/source-watch.mjs";

const PREFIXES = ["https://example.org/mea/"];

function headers(map) {
  return {
    get(name) {
      return map[name.toLowerCase()] ?? null;
    },
  };
}

function response({ status = 200, body = "", location, url }) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return {
    status,
    url,
    headers: headers(location ? { location } : {}),
    async arrayBuffer() {
      return payload;
    },
    body: {
      getReader() {
        let done = false;
        return {
          async read() {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: payload };
          },
          async cancel() {},
        };
      },
    },
  };
}

async function writeRegionTree(root) {
  const regionDir = join(root, "ZZ", "EX");
  const packetDir = join(regionDir, "2026-2027", "concert-band");
  await mkdir(packetDir, { recursive: true });
  await writeFile(
    join(regionDir, "_region.yaml"),
    `schema_version: "0.1.0"
country: ZZ
region: EX
name: Example Region
timezone: America/New_York
allowed_source_prefixes:
  - https://example.org/mea/
provenance:
  verification_status: unverified
  retrieved_at: "2026-08-01T12:00:00Z"
  sources:
    - { url: "https://example.org/mea/all-state", kind: web_page }
`,
  );
  await writeFile(
    join(packetDir, "_ensemble.yaml"),
    `schema_version: "0.1.0"
ensemble_type: concert-band
level: high_school
ensemble: { name: Example Band }
provenance:
  verification_status: unverified
  retrieved_at: "2026-08-01T12:00:00Z"
  sources:
    - { url: "https://example.org/mea/band", kind: web_page }
    - { kind: email, received_from_org: Example MEA, received_at: "2026-08-01T12:00:00Z" }
    - { url: "https://example.org/mea/private", kind: web_page, access: member_gated }
`,
  );
  await writeFile(
    join(packetDir, "clarinet.yaml"),
    `schema_version: "0.1.0"
id: ZZ/EX/2026-2027/concert-band/clarinet
provenance:
  verification_status: unverified
  retrieved_at: "2026-08-01T12:00:00Z"
  sources:
    - url: "https://example.org/mea/clarinet.pdf"
      kind: pdf
      sha256: "${hashBytes(Buffer.from("%PDF-clarinet"))}"
      hash_basis: bytes
`,
  );
}

describe("source watch", () => {
  test("normalizes HTML text before hashing", () => {
    const html = "<html><style>p{}</style><script>void 0</script><p>Hello&nbsp;world</p></html>";
    assert.equal(normalizeText(html), "Hello world");
    assert.equal(digestFor(Buffer.from(html), "normalized_text"), digestFor(Buffer.from("Hello   world"), "normalized_text"));
    assert.notEqual(digestFor(Buffer.from(html), "bytes"), digestFor(Buffer.from("Hello world"), "bytes"));
  });

  test("collects public packet URLs and skips email and member-gated sources", async () => {
    const root = await mkdtemp(join(tmpdir(), "source-watch-data-"));
    try {
      await writeRegionTree(root);
      const regions = await collectWatchTargets(root);
      assert.equal(regions.length, 1);
      assert.deepEqual(
        regions[0].sources.map((source) => source.url),
        ["https://example.org/mea/all-state", "https://example.org/mea/band", "https://example.org/mea/clarinet.pdf"],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("re-checks the allowlist after redirects and reports a dead link", async () => {
    const allowed = await fetchAllowlisted("https://example.org/mea/start", PREFIXES, {
      fetchImpl: async (url) => {
        if (url === "https://example.org/mea/start") {
          return response({ status: 302, location: "https://example.org/mea/final" });
        }
        return response({ status: 200, body: "ok" });
      },
    });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.finalUrl, "https://example.org/mea/final");

    const off = await fetchAllowlisted("https://example.org/mea/start", PREFIXES, {
      fetchImpl: async () => response({ status: 302, location: "https://evil.example/elsewhere" }),
    });
    assert.equal(off.ok, false);
    assert.equal(off.reason, "off-allowlist");

    const dead = await watchSource(
      { url: "https://example.org/mea/missing", citedBy: ["packet.yaml"], kind: "web_page" },
      PREFIXES,
      { fetchImpl: async () => response({ status: 404, body: "gone" }) },
    );
    assert.equal(dead.status, "dead");
    assert.equal(dead.httpStatus, 404);
  });

  test("compares stored hashes and discards the temporary download", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "source-watch-tmp-"));
    const body = Buffer.from("%PDF-clarinet");
    try {
      const match = await watchSource(
        {
          url: "https://example.org/mea/clarinet.pdf",
          kind: "pdf",
          sha256: hashBytes(body),
          hash_basis: "bytes",
          citedBy: ["clarinet.yaml"],
        },
        PREFIXES,
        { tempRoot, fetchImpl: async () => response({ status: 200, body }) },
      );
      assert.equal(match.status, "ok");
      assert.equal(match.sha256, hashBytes(body));

      const changed = await watchSource(
        {
          url: "https://example.org/mea/clarinet.pdf",
          kind: "pdf",
          sha256: hashBytes(body),
          hash_basis: "bytes",
          citedBy: ["clarinet.yaml"],
        },
        PREFIXES,
        { tempRoot, fetchImpl: async () => response({ status: 200, body: Buffer.from("%PDF-changed") }) },
      );
      assert.equal(changed.status, "changed");
      assert.deepEqual(await readdir(tempRoot), []);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  test("builds one issue body per region and does not rewrite packets", async () => {
    const root = await mkdtemp(join(tmpdir(), "source-watch-run-"));
    try {
      await writeRegionTree(root);
      const before = await readFile(join(root, "ZZ/EX/2026-2027/concert-band/clarinet.yaml"), "utf8");
      const result = await runSourceWatch({
        dataRoot: root,
        now: new Date("2026-12-29T17:00:00Z"),
        warnings: [
          {
            level: "warning",
            code: "W801",
            file: "ZZ/EX/_region.yaml",
            message: "retrieved_at is older than 180 days",
          },
          {
            level: "warning",
            code: "W802",
            file: "ZZ/EX/2026-2027/concert-band/_ensemble.yaml",
            message: "deadline is within 14 days and the packet is not human_verified",
          },
        ],
        fetchImpl: async (url) => {
          if (url.endsWith(".pdf")) return response({ status: 200, body: Buffer.from("%PDF-clarinet") });
          if (url.endsWith("/band")) return response({ status: 404, body: "missing" });
          return response({ status: 200, body: "<p>All-state</p>" });
        },
      });
      assert.equal(result.reports.length, 1);
      const report = result.reports[0];
      assert.equal(report.title, issueTitle("ZZ", "EX"));
      assert.equal(report.findings.hasFindings, true);
      assert.match(report.body, /Dead links/);
      assert.match(report.body, /Stale retrieval/);
      assert.match(report.body, /Upcoming deadlines/);
      assert.equal(await readFile(join(root, "ZZ/EX/2026-2027/concert-band/clarinet.yaml"), "utf8"), before);
      const rendered = renderIssueBody(
        { country: "ZZ", region: "EX" },
        {
          ...report.findings,
          dead: [
            {
              url: "https://example.org/mea/file",
              reason: "off-allowlist",
              finalUrl: "https://cdn.example/doc.pdf?X-Amz-Security-Token=secret&X-Amz-Signature=abc",
              citedBy: ["packet.yaml"],
            },
          ],
        },
        result.checkedAt,
      );
      assert.match(rendered, /does not rewrite packets/);
      assert.equal(rendered.includes("secret"), false);
      assert.equal(publicUrl("https://cdn.example/doc.pdf?X-Amz-Security-Token=secret"), "https://cdn.example/doc.pdf");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("opens, updates, and closes one issue per region", async () => {
    const calls = [];
    const issues = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
      if (url.includes("/issues?") && (init.method ?? "GET") === "GET") {
        return { ok: true, status: 200, async text() { return JSON.stringify(issues); } };
      }
      if (url.endsWith("/issues") && init.method === "POST") {
        const created = { number: 12, title: JSON.parse(init.body).title, state: "open" };
        issues.push(created);
        return { ok: true, status: 201, async text() { return JSON.stringify(created); } };
      }
      if (url.includes("/comments") && init.method === "POST") {
        return { ok: true, status: 201, async text() { return JSON.stringify({ id: 1 }); } };
      }
      if (init.method === "PATCH") {
        const number = Number(url.split("/").pop());
        const issue = issues.find((entry) => entry.number === number);
        Object.assign(issue, JSON.parse(init.body));
        return { ok: true, status: 200, async text() { return JSON.stringify(issue); } };
      }
      return { ok: false, status: 500, async text() { return "unexpected"; } };
    };

    const finding = {
      title: issueTitle("US", "WV"),
      body: "dead link",
      findings: { hasFindings: true },
    };
    const created = await syncRegionIssues([finding], { repo: "markstimo/audition-tracker", token: "t", fetchImpl });
    assert.deepEqual(created, [{ title: "Source watch: US/WV", action: "created", number: 12 }]);

    const updated = await syncRegionIssues([{ ...finding, body: "still dead" }], {
      repo: "markstimo/audition-tracker",
      token: "t",
      fetchImpl,
    });
    assert.equal(updated[0].action, "updated");

    const closed = await syncRegionIssues(
      [{ title: issueTitle("US", "WV"), body: null, findings: { hasFindings: false } }],
      { repo: "markstimo/audition-tracker", token: "t", fetchImpl },
    );
    assert.equal(closed[0].action, "closed");
    assert.equal(issues[0].state, "closed");
  });

  test("production data sources stay on each region allowlist", async () => {
    const regions = await collectWatchTargets(join(REPO_ROOT, "data"));
    assert.ok(regions.some((region) => region.region === "WV" && region.sources.length > 0));
    for (const region of regions) {
      for (const source of region.sources) {
        assert.equal(
          matchesAllowlist(source.url, region.prefixes),
          true,
          `${source.url} is not covered by a prefix in ${region.country}/${region.region}`,
        );
      }
    }
  });
});
