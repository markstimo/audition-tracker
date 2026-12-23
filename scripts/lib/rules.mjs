import { sep } from "node:path";
import { SCHEMA_VERSION } from "./config.mjs";
import { loadDataRoot, loadVocab, locateDataRoot } from "./load.mjs";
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
  return fileAbs === scopeAbs || fileAbs.startsWith(scopeAbs.endsWith(sep) ? scopeAbs : scopeAbs + sep);
}

export async function validateTarget(target) {
  const { root, abs: scopeAbs } = await locateDataRoot(target);
  const { files, issues: loadIssues } = await loadDataRoot(root);
  const vocab = await loadVocab();
  const closed = await closedValidators();
  const open = await openValidator();
  const issues = loadIssues.map((issue) => ({ level: "error", ...issue }));
  const at = (file) => ({ file: file.file, abs: file.abs });
  const report = (file, code, path, message) => issues.push({ level: "error", code, ...at(file), path, message });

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

    const target = { level: "error", ...at(file) };
    if (!closed.packet(result.packet)) issues.push(...schemaIssues(closed.packet.errors, "E102", target, "(resolved) "));
    if (!open(result.packet)) issues.push(...schemaIssues(open.errors, "E102", target, "(resolved, published schema) "));
    packets.push({ file, packet: result.packet });
  }

  return {
    root,
    issues: issues.filter((issue) => inScope(scopeAbs, issue.abs)),
    packets: packets.filter(({ file }) => inScope(scopeAbs, file.abs)),
  };
}
