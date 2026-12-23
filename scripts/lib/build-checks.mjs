import { readFile } from "node:fs/promises";
import { createAjv } from "./schemas.mjs";
import { contentSha256, packetSha256, sha256Hex } from "./hash.mjs";

export function checkApiOutput(documents, schemas) {
  const issues = [];
  const ajv = createAjv();
  const added = new Set();
  for (const schema of Object.values(schemas)) {
    if (schema.$id && !added.has(schema.$id)) {
      ajv.addSchema(schema);
      added.add(schema.$id);
    }
  }
  for (const [name, schema] of Object.entries(schemas)) {
    const validate = schema.$id ? ajv.getSchema(schema.$id) : ajv.compile(schema);
    if (!validate(documents[name])) {
      issues.push({ level: "error", code: "E701", file: name, path: "", message: "output does not validate against its API schema" });
    }
  }
  return issues;
}

export function checkReproducible(first, second) {
  if (first === second) return [];
  return [{ level: "error", code: "E702", file: "", path: "", message: "two builds with the same inputs were not byte-identical" }];
}

export function checkIndexHashes(index, bundles) {
  const issues = [];
  for (const region of index.regions ?? []) {
    for (const cycle of region.cycles ?? []) {
      const bundle = bundles[cycle.bundle_url];
      const bundleText = typeof bundle === "string" ? bundle : bundle ? JSON.stringify(bundle) : null;
      if (!bundleText || sha256Hex(bundleText) !== cycle.bundle_sha256) {
        issues.push({ level: "error", code: "E703", file: cycle.bundle_url, path: "", message: "bundle hash does not match the index" });
        if (!bundle) continue;
      }
      const packets = typeof bundle === "string" ? JSON.parse(bundle).packets : bundle.packets;
      for (const candidate of cycle.ensembles?.flatMap((ensemble) => ensemble.candidates ?? []) ?? []) {
        const packet = packets.find((entry) => entry.id === candidate.id);
        if (!packet || packetSha256(packet) !== candidate.packet_sha256 || contentSha256(packet) !== candidate.content_sha256) {
          issues.push({ level: "error", code: "E703", file: candidate.id, path: "", message: "packet hash does not match the index" });
        }
      }
    }
  }
  return issues;
}

export function checkNoFixtures(index) {
  const issues = [];
  for (const region of index.regions ?? []) {
    if (region.country === "ZZ") {
      issues.push({ level: "error", code: "E704", file: "api/v1/index.json", path: "", message: "a fixture region appears in a production build" });
    }
    for (const cycle of region.cycles ?? []) {
      for (const ensemble of cycle.ensembles ?? []) {
        for (const candidate of ensemble.candidates ?? []) {
          if (candidate.fixture || String(candidate.id).startsWith("ZZ/")) {
            issues.push({ level: "error", code: "E704", file: candidate.id, path: "", message: "a fixture appears in a production build" });
          }
        }
      }
    }
  }
  return issues;
}

export async function checkPublishedSchema(committedPath, generatedText) {
  const committed = await readFile(committedPath, "utf8");
  if (committed === generatedText) return [];
  return [{ level: "error", code: "E705", file: committedPath, path: "", message: "committed consumer schema does not match the generator" }];
}
