import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { urlMatchesPrefix } from "./checks.mjs";
import { loadDataRoot } from "./load.mjs";
import { validateTarget } from "./rules.mjs";

export const ISSUE_TITLE_PREFIX = "Source watch:";
export const USER_AGENT = "audition-tracker-source-watch";
export const MAX_REDIRECTS = 8;
export const MAX_BYTES = 25 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 30_000;

const WATCH_WARNING_CODES = new Set(["W801", "W802"]);

export function issueTitle(country, region) {
  return `${ISSUE_TITLE_PREFIX} ${country}/${region}`;
}

export function isPublicHttpsSource(source) {
  if (!source || typeof source !== "object") return false;
  if (source.kind === "email") return false;
  if (source.access === "member_gated") return false;
  return typeof source.url === "string" && source.url.startsWith("https://");
}

export function matchesAllowlist(url, prefixes) {
  return (prefixes ?? []).some((prefix) => urlMatchesPrefix(url, prefix));
}

// Signed download links can carry credentials in the query string. Keep those
// out of issue bodies and reports.
export function publicUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    return parsed.href;
  } catch {
    return String(url ?? "");
  }
}

// HTML pages change with incidental markup. Hash a stable text form so a
// stored `normalized_text` digest can be compared on the next watch.
export function normalizeText(input) {
  let text = Buffer.isBuffer(input) ? input.toString("utf8") : String(input ?? "");
  text = text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ");
  text = text.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
  text = text.replace(/<[^>]+>/g, " ");
  text = text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  text = text.normalize("NFKC").replace(/\s+/g, " ").trim();
  return text;
}

export function hashBytes(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function hashNormalizedText(buffer) {
  return hashBytes(Buffer.from(normalizeText(buffer), "utf8"));
}

export function digestFor(buffer, hashBasis) {
  if (hashBasis === "normalized_text") return hashNormalizedText(buffer);
  return hashBytes(buffer);
}

function regionKey(country, region) {
  return `${country}/${region}`;
}

function addSource(bucket, file, source, field) {
  const url = source[field];
  if (typeof url !== "string" || !url.startsWith("https://")) return;
  if (field === "url" && !isPublicHttpsSource(source)) return;
  if (field === "archived_url" && source.access === "member_gated") return;
  const existing = bucket.sources.get(url) ?? {
    url,
    kind: source.kind ?? "web_page",
    sha256: field === "url" ? source.sha256 : undefined,
    hash_basis: field === "url" ? source.hash_basis : undefined,
    citedBy: [],
  };
  if (field === "url") {
    if (source.sha256 && !existing.sha256) existing.sha256 = source.sha256;
    if (source.hash_basis && !existing.hash_basis) existing.hash_basis = source.hash_basis;
    if (source.kind) existing.kind = source.kind;
  }
  if (!existing.citedBy.includes(file.file)) existing.citedBy.push(file.file);
  bucket.sources.set(url, existing);
}

export async function collectWatchTargets(dataRoot) {
  const { files, issues } = await loadDataRoot(dataRoot);
  if (issues.length) {
    const error = new Error(`could not load ${dataRoot}`);
    error.issues = issues;
    throw error;
  }
  const regions = new Map();
  for (const file of files.filter((entry) => entry.parsed && entry.data)) {
    const key = regionKey(file.country, file.region);
    if (!regions.has(key)) {
      regions.set(key, {
        country: file.country,
        region: file.region,
        prefixes: [],
        sources: new Map(),
      });
    }
    const bucket = regions.get(key);
    if (file.kind === "region") {
      bucket.prefixes = file.data.allowed_source_prefixes ?? [];
      bucket.name = file.data.name;
    }
    for (const source of file.data.provenance?.sources ?? []) {
      addSource(bucket, file, source, "url");
      if (source.archived_url) addSource(bucket, file, source, "archived_url");
    }
  }
  return [...regions.values()]
    .map((region) => ({
      ...region,
      sources: [...region.sources.values()].sort((a, b) => a.url.localeCompare(b.url)),
    }))
    .sort((a, b) => regionKey(a.country, a.region).localeCompare(regionKey(b.country, b.region)));
}

export async function collectWatchWarnings(dataRoot, now) {
  const { issues } = await validateTarget(dataRoot, { now });
  return issues.filter((issue) => issue.level === "warning" && WATCH_WARNING_CODES.has(issue.code));
}

function warningRegion(issue) {
  const parts = String(issue.file ?? "").split(/[\\/]/);
  const dataIndex = parts.findIndex((part) => part === "data" || part === "valid" || part === "invalid");
  const start = dataIndex >= 0 ? dataIndex + 1 : 0;
  const country = parts[start];
  const region = parts[start + 1];
  if (country && region) return `${country}/${region}`;
  return null;
}

async function readLimited(response, maxBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error(`response larger than ${maxBytes} bytes`);
    return buffer;
  }
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`response larger than ${maxBytes} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function fetchAllowlisted(url, prefixes, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const hops = [];
  let current = url;

  if (!matchesAllowlist(current, prefixes)) {
    return { ok: false, reason: "off-allowlist", url, finalUrl: current, hops, status: null };
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(current, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: { "user-agent": USER_AGENT, accept: "*/*" },
      });
    } catch (error) {
      clearTimeout(timer);
      const reason = error?.name === "AbortError" ? "timeout" : "network";
      return { ok: false, reason, url, finalUrl: current, hops, status: null, message: error.message };
    }
    clearTimeout(timer);
    hops.push({ url: current, status: response.status });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        return { ok: false, reason: "redirect", url, finalUrl: current, hops, status: response.status };
      }
      let next;
      try {
        next = new URL(location, current).href;
      } catch {
        return { ok: false, reason: "redirect", url, finalUrl: current, hops, status: response.status };
      }
      if (!next.startsWith("https://") || !matchesAllowlist(next, prefixes)) {
        return {
          ok: false,
          reason: "off-allowlist",
          url,
          finalUrl: next,
          hops,
          status: response.status,
        };
      }
      current = next;
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      return { ok: false, reason: "http", url, finalUrl: current, hops, status: response.status };
    }

    if (!matchesAllowlist(current, prefixes)) {
      return { ok: false, reason: "off-allowlist", url, finalUrl: current, hops, status: response.status };
    }

    try {
      const body = await readLimited(response, maxBytes);
      return { ok: true, url, finalUrl: current, hops, status: response.status, body };
    } catch (error) {
      return { ok: false, reason: "body", url, finalUrl: current, hops, status: response.status, message: error.message };
    }
  }

  return { ok: false, reason: "redirect", url, finalUrl: current, hops, status: null, message: "too many redirects" };
}

async function hashInTemp(body, hashBasis, tempRoot) {
  const dir = await mkdtemp(join(tempRoot ?? tmpdir(), "source-watch-"));
  const file = join(dir, "fetch.bin");
  try {
    await writeFile(file, body);
    const stored = await readFile(file);
    return digestFor(stored, hashBasis ?? "bytes");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function watchSource(source, prefixes, options = {}) {
  const fetched = await fetchAllowlisted(source.url, prefixes, options);
  if (!fetched.ok) {
    return {
      url: source.url,
      citedBy: source.citedBy,
      status: "dead",
      reason: fetched.reason,
      httpStatus: fetched.status,
      finalUrl: fetched.finalUrl,
      message: fetched.message ?? null,
    };
  }

  const hashBasis = source.hash_basis ?? (source.kind === "pdf" ? "bytes" : "normalized_text");
  const digest = await hashInTemp(fetched.body, hashBasis, options.tempRoot);
  const result = {
    url: source.url,
    citedBy: source.citedBy,
    status: "ok",
    httpStatus: fetched.status,
    finalUrl: fetched.finalUrl,
    sha256: digest,
    hash_basis: hashBasis,
    stored_sha256: source.sha256 ?? null,
  };
  if (source.sha256 && source.sha256 !== digest) result.status = "changed";
  return result;
}

function findingsForRegion(region, results, warnings) {
  const dead = results.filter((entry) => entry.status === "dead");
  const changed = results.filter((entry) => entry.status === "changed");
  const stale = warnings.filter((issue) => issue.code === "W801");
  const deadlines = warnings.filter((issue) => issue.code === "W802");
  return { dead, changed, stale, deadlines, hasFindings: dead.length + changed.length + stale.length + deadlines.length > 0 };
}

export function renderIssueBody(region, report, checkedAt) {
  const lines = [
    `Weekly source watch for ${region.country}/${region.region}.`,
    "",
    "This issue is maintained by the source-watch workflow. It does not rewrite packets or publish the API.",
    `Checked at: ${checkedAt}`,
    "",
  ];
  if (report.dead.length) {
    lines.push("## Dead links", "");
    for (const entry of report.dead) {
      const detail =
        entry.reason === "off-allowlist"
          ? `redirected off the allowlist to ${publicUrl(entry.finalUrl)}`
          : entry.reason === "http"
            ? `HTTP ${entry.httpStatus}`
            : entry.reason;
      lines.push(`- ${publicUrl(entry.url)} — ${detail}`);
      for (const file of entry.citedBy ?? []) lines.push(`  - cited by \`${file}\``);
    }
    lines.push("");
  }
  if (report.changed.length) {
    lines.push("## Hash mismatches", "");
    for (const entry of report.changed) {
      lines.push(`- ${publicUrl(entry.url)}`);
      lines.push(`  - stored \`${entry.stored_sha256}\` (${entry.hash_basis})`);
      lines.push(`  - fetched \`${entry.sha256}\``);
      for (const file of entry.citedBy ?? []) lines.push(`  - cited by \`${file}\``);
    }
    lines.push("");
  }
  if (report.stale.length) {
    lines.push("## Stale retrieval", "");
    for (const issue of report.stale) {
      lines.push(`- ${issue.code} \`${issue.file}\`: ${issue.message}`);
    }
    lines.push("");
  }
  if (report.deadlines.length) {
    lines.push("## Upcoming deadlines", "");
    for (const issue of report.deadlines) {
      lines.push(`- ${issue.code} \`${issue.file}\`: ${issue.message}`);
    }
    lines.push("");
  }
  lines.push("Fetched pages were hashed in a temporary folder and discarded. No source document is stored in this repository.");
  return lines.join("\n");
}

export async function runSourceWatch(options = {}) {
  const dataRoot = options.dataRoot;
  const now = options.now ?? new Date();
  const checkedAt = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const regions = await collectWatchTargets(dataRoot);
  const warnings = options.warnings ?? (await collectWatchWarnings(dataRoot, now));
  const warningsByRegion = new Map();
  for (const issue of warnings) {
    const key = warningRegion(issue);
    if (!key) continue;
    if (!warningsByRegion.has(key)) warningsByRegion.set(key, []);
    warningsByRegion.get(key).push(issue);
  }

  const reports = [];
  for (const region of regions) {
    const results = [];
    for (const source of region.sources) {
      results.push(await watchSource(source, region.prefixes, options));
    }
    const regionWarnings = warningsByRegion.get(regionKey(region.country, region.region)) ?? [];
    const findings = findingsForRegion(region, results, regionWarnings);
    reports.push({
      country: region.country,
      region: region.region,
      title: issueTitle(region.country, region.region),
      results,
      warnings: regionWarnings,
      findings,
      body: findings.hasFindings ? renderIssueBody(region, findings, checkedAt) : null,
    });
  }
  return { checkedAt, reports };
}

async function githubJson(path, { token, method = "GET", body, fetchImpl = fetch }) {
  const response = await fetchImpl(`https://api.github.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": USER_AGENT,
      "x-github-api-version": "2022-11-28",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }
  if (!response.ok) {
    const error = new Error(`GitHub ${method} ${path} failed: ${response.status} ${data?.message ?? text}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function listRepoIssues(repo, token, fetchImpl = fetch) {
  const issues = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = await githubJson(`/repos/${repo}/issues?state=all&per_page=100&page=${page}`, { token, fetchImpl });
    issues.push(...batch.filter((issue) => !issue.pull_request));
    if (batch.length < 100) break;
  }
  return issues;
}

export async function syncRegionIssues(reports, { repo, token, fetchImpl = fetch }) {
  const existing = await listRepoIssues(repo, token, fetchImpl);
  const actions = [];
  for (const report of reports) {
    const match = existing.find((issue) => issue.title === report.title);
    if (report.findings.hasFindings) {
      if (!match) {
        const created = await githubJson(`/repos/${repo}/issues`, {
          token,
          method: "POST",
          fetchImpl,
          body: { title: report.title, body: report.body, labels: ["needs-triage"] },
        });
        actions.push({ title: report.title, action: "created", number: created.number });
      } else {
        await githubJson(`/repos/${repo}/issues/${match.number}`, {
          token,
          method: "PATCH",
          fetchImpl,
          body: { title: report.title, body: report.body, state: "open", labels: ["needs-triage"] },
        });
        actions.push({ title: report.title, action: match.state === "closed" ? "reopened" : "updated", number: match.number });
      }
    } else if (match && match.state === "open") {
      await githubJson(`/repos/${repo}/issues/${match.number}/comments`, {
        token,
        method: "POST",
        fetchImpl,
        body: { body: "Source watch found no dead links, hash mismatches, stale retrievals, or upcoming-deadline warnings." },
      });
      await githubJson(`/repos/${repo}/issues/${match.number}`, {
        token,
        method: "PATCH",
        fetchImpl,
        body: { state: "closed" },
      });
      actions.push({ title: report.title, action: "closed", number: match.number });
    }
  }
  return actions;
}
