import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { parse, parseAllDocuments, visit } from "yaml";
import { MAX_DATA_FILE_BYTES, REPO_ROOT } from "./config.mjs";

const COUNTRY = /^[A-Z]{2}$/;
const REGION = /^[A-Z0-9]{1,3}$/;
const CYCLE = /^[0-9]{4}-[0-9]{4}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const FORBIDDEN_EXTENSIONS = new Set([
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".tif",
  ".tiff",
  ".svg",
  ".bmp",
  ".heic",
  ".mp3",
  ".wav",
  ".m4a",
  ".aac",
  ".flac",
  ".ogg",
  ".aiff",
  ".musicxml",
  ".mxl",
  ".mscz",
  ".mscx",
  ".mid",
  ".midi",
  ".ly",
  ".ily",
]);

// A data root is `data/`, `fixtures/valid/`, or one `fixtures/invalid/<case>/`.
// Any path inside one validates against the whole root, reported for the path.
export async function locateDataRoot(target) {
  const abs = resolve(target);
  for (let dir = abs; dir !== dirname(dir); dir = dirname(dir)) {
    const name = basename(dir);
    const parent = basename(dirname(dir));
    const grandparent = basename(dirname(dirname(dir)));
    if (name === "data" && dirname(dir) === REPO_ROOT.replace(/[\\/]$/, "")) return { root: dir, abs };
    if (name === "valid" && parent === "fixtures") return { root: dir, abs };
    if (parent === "invalid" && grandparent === "fixtures") return { root: dir, abs };
  }
  const info = await stat(abs);
  return { root: info.isDirectory() ? abs : dirname(abs), abs };
}

export function displayPath(abs) {
  const rel = relative(process.cwd(), abs);
  return rel.startsWith("..") ? abs : rel.split(sep).join("/");
}

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function classify(segments) {
  const [country, region, cycle, ensembleId, file] = segments;
  if (!COUNTRY.test(country ?? "") || !REGION.test(region ?? "")) return null;
  if (segments.length === 3 && cycle === "_region.yaml") return { kind: "region", country, region };
  if (segments.length !== 5 || !CYCLE.test(cycle) || !SLUG.test(ensembleId)) return null;
  if (file === "_ensemble.yaml") return { kind: "ensemble", country, region, cycle, ensembleId };
  const slug = file.replace(/\.yaml$/, "");
  if (file.endsWith(".yaml") && SLUG.test(slug)) return { kind: "candidate", country, region, cycle, ensembleId, slug };
  return null;
}

function parseYaml(text) {
  const problems = [];
  const docs = parseAllDocuments(text, { uniqueKeys: true });
  if (!Array.isArray(docs) || docs.length !== 1) {
    problems.push("must contain exactly one YAML document");
    return { problems };
  }
  const [doc] = docs;
  for (const error of doc.errors) problems.push(error.message.split("\n")[0]);
  let usesAnchors = false;
  visit(doc, {
    Alias() {
      usesAnchors = true;
      return visit.BREAK;
    },
    Node(_, node) {
      if (node.anchor) {
        usesAnchors = true;
        return visit.BREAK;
      }
    },
  });
  if (usesAnchors) problems.push("must not use YAML anchors or aliases");
  if (problems.length) return { problems };
  return { problems, data: doc.toJS() };
}

export function isForbiddenFile(abs) {
  return FORBIDDEN_EXTENSIONS.has(extname(abs).toLowerCase());
}

// Returns every YAML file under the root, classified by its position in the
// tree, plus E101/E103/E107 problems found while loading.
export async function loadDataRoot(root) {
  const files = [];
  const issues = [];
  for (const abs of await walk(root)) {
    const segments = relative(root, abs).split(sep);
    const shown = displayPath(abs);
    const info = await stat(abs);
    if (isForbiddenFile(abs)) {
      issues.push({ code: "E107", file: shown, abs, message: "is a forbidden file type; store citations and source URLs only" });
      continue;
    }
    if (/\.ya?ml$/.test(abs) && info.size > MAX_DATA_FILE_BYTES) {
      issues.push({ code: "E107", file: shown, abs, message: `is larger than ${MAX_DATA_FILE_BYTES} bytes` });
    }
    if (!/\.ya?ml$/.test(abs)) continue;
    const place = classify(segments);
    if (!place) {
      issues.push({ code: "E103", file: shown, abs, message: "is not at <COUNTRY>/<REGION>/_region.yaml or <COUNTRY>/<REGION>/<CYCLE>/<ensemble_id>/<slug>.yaml" });
      continue;
    }
    const { problems, data } = parseYaml(await readFile(abs, "utf8"));
    for (const message of problems) issues.push({ code: "E101", file: shown, abs, message });
    files.push({ ...place, abs, file: shown, rel: segments.join("/"), data, parsed: problems.length === 0 });
  }
  return { files, issues };
}

export async function loadVocab() {
  const read = async (name) => parse(await readFile(join(REPO_ROOT, "vocab", name), "utf8"));
  const [instruments, parts, voiceParts, verifiers, regions] = await Promise.all(
    ["instruments.yaml", "parts.yaml", "voice-parts.yaml", "verifiers.yaml", "regions.yaml"].map(read),
  );
  return {
    instruments: instruments.instruments,
    parts: parts.parts,
    voiceParts: voiceParts.voice_parts,
    verifiers: verifiers.verifiers,
    regions: regions.regions,
  };
}
