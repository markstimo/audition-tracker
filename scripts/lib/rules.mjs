import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { parse } from "yaml";
import { REPO_ROOT, SCHEMA_VERSION } from "./config.mjs";
import { checkClaims, checkFile, checkPacket, checkPacketIds, findContactDetails, promoteWarnings } from "./checks.mjs";
import { changeIssues } from "./changes.mjs";
import { listFiles, showFile } from "./git.mjs";
import { displayPath, loadDataRoot, loadVocab, locateDataRoot } from "./load.mjs";
import { resolvePacket } from "./resolve.mjs";
import { closedValidators, openValidator } from "./schemas.mjs";

const COMBINATOR_KEYWORDS = new Set(["if", "anyOf", "allOf", "oneOf"]);

function ajvMessage(error) {
  const p = error.params;
  switch (error.keyword) {
    case "unevaluatedProperties":
      return `has unknown key "${p.unevaluatedProperty}"`;
    case "required":
      return `is missing "${p.missingProperty}"`;
    case "enum":
      return `must be one of: ${p.allowedValues.join(", ")}`;
    case "not": {
      const forbidden = error.parentSchema?.not?.required;
      return forbidden ? `must not contain ${forbidden.map((key) => `"${key}"`).join(" together with ")}` : "has a combination of fields that is not allowed";
    }
    case "dependentRequired":
      return `has "${p.property}" so it also needs "${p.missingProperty}"`;
    default:
      return error.message;
  }
}

// Ajv reports properties of a failed `then` branch as unevaluated. Those
// reports are dropped when a more specific error explains the failure.
export function schemaIssues(errors, code, target, pathPrefix = "") {
  const relevant = (errors ?? []).filter((e) => !COMBINATOR_KEYWORDS.has(e.keyword));
  const specific = relevant.filter((e) => e.keyword !== "unevaluatedProperties");
  const kept = relevant.filter(
    (e) => e.keyword !== "unevaluatedProperties" || !specific.some((s) => s.instancePath.startsWith(e.instancePath)),
  );
  const seen = new Set();
  const issues = [];
  for (const error of kept) {
    const issue = { code, ...target, path: pathPrefix + (error.instancePath || "/"), message: ajvMessage(error) };
    const key = `${issue.path} ${issue.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      issues.push(issue);
    }
  }
  return issues;
}

function inScope(scopeAbs, fileAbs) {
  if (!fileAbs) return true;
  return fileAbs === scopeAbs || fileAbs.startsWith(scopeAbs.endsWith(sep) ? scopeAbs : scopeAbs + sep);
}

function underFixtures(root) {
  const rel = relative(REPO_ROOT, root).split(sep).join("/");
  return rel === "fixtures" || rel.startsWith("fixtures/");
}

async function prefixesFromBase(ref, file) {
  const regionPath = relative(REPO_ROOT, join(file.abs, "..", "..", "..", "_region.yaml"));
  // Candidate and ensemble files sit three levels below the region file;
  // a region file is the region file itself.
  const path = file.kind === "region" ? relative(REPO_ROOT, file.abs) : regionPath;
  const text = showFile(ref, path.split(sep).join("/"));
  // A region that is not on the base ref is introducing its allowlist.
  // Use the working-tree prefixes so that first _region.yaml can cite them.
  if (!text) return file.data?.allowed_source_prefixes ?? [];
  const data = parse(text);
  return data?.allowed_source_prefixes ?? [];
}

function verifiersFromBase(ref) {
  const text = showFile(ref, "vocab/verifiers.yaml");
  if (!text) return [];
  return parse(text)?.verifiers ?? [];
}

export async function validateTarget(target, options = {}) {
  const now = options.now ?? new Date();
  const { root, abs: scopeAbs } = await locateDataRoot(target);
  const { files, issues: loadIssues } = await loadDataRoot(root);
  const vocab = options.vocab ?? (await loadVocab());
  if (options.verifiers) vocab.verifiers = options.verifiers;
  else if (options.changedSince) vocab.verifiers = verifiersFromBase(options.changedSince);
  const closed = await closedValidators();
  const open = await openValidator();
  const issues = loadIssues.map((issue) => ({ level: "error", ...issue }));
  const at = (file) => ({ file: file.file, abs: file.abs });
  const report = (file, code, path, message) => issues.push({ level: "error", code, ...at(file), path, message });
  const fixtures =
    root !== join(REPO_ROOT, "data") &&
    (underFixtures(root) || files.some((file) => file.kind === "region" && file.data?.fixture === true));

  for (const file of files.filter((f) => f.parsed)) {
    const validate = closed[file.kind];
    file.valid = validate(file.data);
    if (!file.valid) issues.push(...schemaIssues(validate.errors, "E102", { level: "error", ...at(file) }));
    if (file.data === null || typeof file.data !== "object") continue;
    if (file.data.schema_version !== SCHEMA_VERSION) {
      report(file, "E104", "/schema_version", `must be "${SCHEMA_VERSION}", the repository's schema version`);
    }
    if (file.kind === "candidate") {
      const expected = file.rel.replace(/\.yaml$/, "");
      if (file.data.id !== expected) report(file, "E104", "/id", `must equal its path, "${expected}"`);
    }
  }

  const regions = new Map(files.filter((f) => f.kind === "region").map((f) => [`${f.country}/${f.region}`, f]));
  const ensembles = new Map(
    files.filter((f) => f.kind === "ensemble").map((f) => [`${f.country}/${f.region}/${f.cycle}/${f.ensembleId}`, f]),
  );
  for (const file of files.filter((f) => f.kind !== "region")) {
    if (!regions.has(`${file.country}/${file.region}`)) report(file, "E103", "", `has no ${file.country}/${file.region}/_region.yaml`);
  }

  const vocabRegions = new Map(vocab.regions.map((entry) => [entry.code, entry]));
  for (const file of files.filter((f) => f.kind === "region")) {
    const code = `${file.country}/${file.region}`;
    const entry = vocabRegions.get(code);
    if (!entry) report(file, "E106", "", `region ${code} is not in vocab/regions.yaml`);
    else if (entry.reserved && !fixtures) report(file, "E106", "", `region ${code} is reserved for fixtures`);
  }

  issues.push(...checkPacketIds(files), ...checkClaims(files));

  const prefixCache = new Map();
  const context = {
    now,
    underFixtures: fixtures,
    verifiers: vocab.verifiers,
    vocabRegions,
    instruments: new Map(vocab.instruments.map((entry) => [entry.id, entry])),
    parts: new Map(vocab.parts.map((entry) => [entry.id, entry])),
    voiceParts: new Map(vocab.voiceParts.map((entry) => [entry.id, entry])),
    regions,
    ensembleIds: new Set(ensembles.keys()),
    packetIds: new Set(files.filter((f) => f.kind === "candidate" && f.data?.id).map((f) => f.data.id)),
    ensembleTypeFor(file) {
      if (file.kind === "ensemble") return file.data?.ensemble_type;
      if (file.kind === "candidate") return ensembles.get(`${file.country}/${file.region}/${file.cycle}/${file.ensembleId}`)?.data?.ensemble_type;
      return undefined;
    },
    prefixesFor(file) {
      if (!options.changedSince) {
        return regions.get(`${file.country}/${file.region}`)?.data?.allowed_source_prefixes ?? null;
      }
      const key = `${file.country}/${file.region}`;
      if (!prefixCache.has(key)) prefixCache.set(key, null);
      return prefixCache.get(key);
    },
  };

  if (options.changedSince) {
    for (const file of files.filter((f) => f.kind === "region")) {
      prefixCache.set(`${file.country}/${file.region}`, await prefixesFromBase(options.changedSince, file));
    }
  }

  for (const file of files.filter((f) => f.parsed)) {
    issues.push(...checkFile(file, context));
  }

  const packets = [];
  for (const file of files.filter((f) => f.kind === "candidate")) {
    const ensembleKey = `${file.country}/${file.region}/${file.cycle}/${file.ensembleId}`;
    const ensemble = ensembles.get(ensembleKey);
    const region = regions.get(`${file.country}/${file.region}`);
    if (!ensemble) {
      report(file, "E103", "", `has no _ensemble.yaml in ${ensembleKey}`);
      continue;
    }
    if (!file.valid || !ensemble.valid || !region?.valid) continue;

    const result = resolvePacket({ region: region.data, ensemble: ensemble.data, candidate: file.data, place: file, vocab });
    for (const issue of result.issues) {
      const owner = issue.target === "ensemble" ? ensemble : file;
      report(owner, issue.code, issue.path, issue.message);
    }
    if (!result.packet) continue;

    const targetIssue = { level: "error", ...at(file) };
    if (!closed.packet(result.packet)) issues.push(...schemaIssues(closed.packet.errors, "E102", targetIssue, "(resolved) "));
    if (!open(result.packet)) issues.push(...schemaIssues(open.errors, "E102", targetIssue, "(resolved, published schema) "));
    issues.push(...checkPacket(file, result.packet, { ...context, regionFile: region }));
    packets.push({ file, packet: result.packet });
  }

  if (!fixtures && root === join(REPO_ROOT, "data")) {
    for (const file of files) {
      const text = await readFile(file.abs, "utf8");
      for (const hit of findContactDetails(text)) {
        issues.push({ level: "error", code: "E408", ...at(file), path: "", message: `contains an ${hit}` });
      }
    }
    const verifierText = await readFile(join(REPO_ROOT, "vocab", "verifiers.yaml"), "utf8");
    for (const hit of findContactDetails(verifierText)) {
      issues.push({
        level: "error",
        code: "E408",
        file: "vocab/verifiers.yaml",
        abs: join(REPO_ROOT, "vocab", "verifiers.yaml"),
        path: "",
        message: `contains an ${hit}`,
      });
    }
  }

  if (options.changedSince) {
    issues.push(...(await compareWithRef(options.changedSince, root, files)));
  }

  const scoped = promoteWarnings(
    issues.filter((issue) => inScope(scopeAbs, issue.abs)),
    options.strict,
  );
  return {
    root,
    issues: scoped,
    packets: packets.filter(({ file }) => inScope(scopeAbs, file.abs)),
  };
}

async function compareWithRef(ref, root, files) {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const relRoot = relative(REPO_ROOT, root).split(sep).join("/");
  const listed = listFiles(ref, relRoot);
  const dir = await mkdtemp(join(tmpdir(), "audition-base-"));
  try {
    for (const path of listed) {
      const text = showFile(ref, path);
      if (text == null) continue;
      const dest = join(dir, path.slice(relRoot.length + 1));
      await mkdir(join(dest, ".."), { recursive: true });
      await writeFile(dest, text);
    }
    const before = await loadDataRoot(dir);
    const releasesBefore = listFiles(ref, "schemas/releases");
    const releasesAfter = listFiles("HEAD", "schemas/releases");
    const beforeText = {};
    const afterText = {};
    for (const path of releasesBefore) beforeText[path] = showFile(ref, path);
    for (const path of releasesAfter) afterText[path] = showFile("HEAD", path);
    // Working tree may differ from HEAD; read current release files from disk.
    for (const path of releasesAfter) {
      try {
        afterText[path] = await readFile(join(REPO_ROOT, path), "utf8");
      } catch {
        afterText[path] = null;
      }
    }
    releasesBefore.text = beforeText;
    releasesAfter.text = afterText;
    return changeIssues(before, { files }, { releasesBefore, releasesAfter }).map((issue) => ({
      ...issue,
      abs: issue.abs?.startsWith("/") ? issue.abs : join(root, issue.file ?? ""),
      file: issue.file?.startsWith(relRoot) ? issue.file : issue.file,
    }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export { displayPath };
