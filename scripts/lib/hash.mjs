import { createHash } from "node:crypto";

// RFC 8785 JSON Canonicalization Scheme, limited to the values YAML and JSON
// produce here: objects, arrays, strings, booleans, null and finite numbers.
export function canonicalize(value) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error("canonical JSON cannot encode a non-finite number");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(",")}}`;
}

export function sha256Hex(text) {
  return createHash("sha256").update(text).digest("hex");
}

export function hashCanonical(value) {
  return sha256Hex(canonicalize(value));
}

const PACKET_OMIT = new Set([
  "schema_version",
  "verification_status",
  "revision",
  "changelog",
  "ensemble_revision",
  "ensemble_changelog",
  "provenance",
  "ensemble_provenance",
]);

// Fields that describe what a student must do. Display text, verification and
// revision history are left out so a wording or status change does not look
// like a requirement change.
export function packetContent(packet) {
  const content = {};
  for (const [key, value] of Object.entries(packet)) {
    if (PACKET_OMIT.has(key)) continue;
    if (key === "requirements") {
      content.requirements = value.map(({ display, ...requirement }) => requirement);
    } else {
      content[key] = value;
    }
  }
  return content;
}

export function contentSha256(packet) {
  return hashCanonical(packetContent(packet));
}

export function packetSha256(packet) {
  return hashCanonical(packet);
}

const CANDIDATE_CONTENT = [
  "id",
  "status",
  "superseded_by",
  "requirements_status",
  "candidate",
  "requirements",
  "selection_groups",
  "equipment",
  "rotation",
  "submission",
  "feeds",
];

const ENSEMBLE_CONTENT = [
  "ensemble_type",
  "level",
  "ensemble",
  "feeds",
  "authority",
  "pathway",
  "eligibility",
  "submission",
];

export function sourceContent(kind, data) {
  const keys = kind === "candidate" ? CANDIDATE_CONTENT : kind === "ensemble" ? ENSEMBLE_CONTENT : [];
  const content = {};
  for (const key of keys) {
    if (data?.[key] !== undefined) content[key] = data[key];
  }
  return content;
}

export function sourceContentHash(kind, data) {
  return hashCanonical(sourceContent(kind, data));
}
