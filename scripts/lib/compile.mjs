import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { REPO_ROOT, SCHEMA_VERSION } from "./config.mjs";
import { contentSha256, packetSha256, sha256Hex } from "./hash.mjs";
import { loadDataRoot, loadVocab } from "./load.mjs";
import { validateTarget } from "./rules.mjs";
import { PUBLISHED_SCHEMA_PATH } from "./schemas.mjs";

export function serializeJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function policyOf(track) {
  if (!track) return "unspecified";
  return typeof track === "string" ? track : (track.policy ?? "unspecified");
}

export function submissionSummary(submission, timezone) {
  return {
    formats: submission.formats,
    deadline: submission.deadline ?? null,
    deadline_status: submission.deadline_status,
    deadline_kind: submission.deadline_kind ?? null,
    late_deadline: submission.late_deadline ?? null,
    timezone: submission.timezone ?? timezone,
    portal_url: submission.portal_url ?? null,
    backing_track: policyOf(submission.backing_track),
    click_track: policyOf(submission.click_track),
  };
}

function sourceUrls(provenance) {
  return (provenance?.sources ?? []).filter((source) => source.url).map((source) => source.url);
}

function compareText(a, b) {
  return a.localeCompare(b);
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const text = serializeJson(value);
  await writeFile(path, text);
  return text;
}

async function copyFile(from, to) {
  await mkdir(dirname(to), { recursive: true });
  await writeFile(to, await readFile(from));
}

async function walkFiles(dir, prefix = "") {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries.sort((a, b) => compareText(a.name, b.name))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(full, rel)));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

export async function validateRoots(roots, options = {}) {
  const issues = [];
  const packets = [];
  for (const root of roots) {
    const result = await validateTarget(root, options);
    issues.push(...result.issues);
    packets.push(...result.packets);
  }
  return { issues, packets };
}

export async function compileApi({ roots, generatedAt, commit, lastSourceCheck }) {
  const vocab = await loadVocab();
  const files = [];
  const packets = [];
  for (const root of roots) {
    const loaded = await loadDataRoot(root);
    files.push(...loaded.files.filter((file) => file.parsed));
    const validated = await validateTarget(root);
    packets.push(...validated.packets);
  }

  const regions = files.filter((file) => file.kind === "region").sort((a, b) => compareText(`${a.country}/${a.region}`, `${b.country}/${b.region}`));
  const ensembles = files.filter((file) => file.kind === "ensemble");
  const candidates = files.filter((file) => file.kind === "candidate");
  const packetById = new Map(packets.map(({ packet }) => [packet.id, packet]));

  const bundles = {};
  const indexRegions = [];

  for (const region of regions) {
    const regionEnsembles = ensembles.filter((file) => file.country === region.country && file.region === region.region);
    const cycles = [...new Set(regionEnsembles.map((file) => file.cycle))].sort(compareText);
    const indexCycles = [];

    for (const cycle of cycles) {
      const cycleEnsembles = regionEnsembles
        .filter((file) => file.cycle === cycle)
        .sort((a, b) => compareText(a.ensembleId, b.ensembleId));
      const cyclePackets = packets
        .map(({ packet }) => packet)
        .filter((packet) => packet.country === region.country && packet.region === region.region && packet.cycle === cycle)
        .sort((a, b) => compareText(a.id, b.id));

      const bundle = {
        api: "v1",
        schema_version: SCHEMA_VERSION,
        country: region.country,
        region: region.region,
        cycle,
        packets: cyclePackets,
      };
      const bundleUrl = `bundles/${region.country}/${region.region}/${cycle}.json`;
      const bundleText = serializeJson(bundle);
      bundles[bundleUrl] = { bundle, text: bundleText };

      const verification = { unverified: 0, llm_extracted: 0, human_verified: 0 };
      for (const packet of cyclePackets) verification[packet.verification_status] += 1;

      const indexEnsembles = cycleEnsembles.map((ensemble) => {
        const authority = (region.data.authorities ?? []).find((entry) => entry.id === ensemble.data.authority);
        const ensemblePackets = cyclePackets.filter((packet) => packet.ensemble_id === ensemble.ensembleId);
        const fedBy = cyclePackets
          .filter((packet) => packet.ensemble_id !== ensemble.ensembleId && (packet.feeds ?? []).includes(ensemble.ensembleId))
          .map((packet) => packet.id)
          .sort(compareText);

        return {
          ensemble_id: ensemble.ensembleId,
          ensemble_type: ensemble.data.ensemble_type,
          level: ensemble.data.level,
          name: ensemble.data.ensemble.name,
          authority: { name: authority?.name ?? ensemble.data.authority, url: authority?.url ?? "" },
          revision: ensemble.data.revision,
          submission: submissionSummary(
            { ...ensemble.data.submission, timezone: ensemble.data.submission.timezone ?? region.data.timezone },
            region.data.timezone,
          ),
          provenance: {
            verification_status: ensemble.data.provenance.verification_status,
            retrieved_at: ensemble.data.provenance.retrieved_at,
            source_urls: sourceUrls(ensemble.data.provenance),
          },
          fed_by: fedBy,
          candidates: ensemblePackets.map((packet) => {
            const source = candidates.find((file) => file.data?.id === packet.id);
            const entry = {
              id: packet.id,
              label: packet.candidate.label,
              instruments: packet.candidate.instruments ?? [],
              voice_parts: packet.candidate.voice_parts ?? [],
              part: packet.candidate.part ?? null,
              status: packet.status,
              requirements_status: packet.requirements_status,
              revision: packet.revision,
              packet_sha256: packetSha256(packet),
              content_sha256: contentSha256(packet),
              verification_status: packet.verification_status,
              retrieved_at: packet.provenance.retrieved_at,
            };
            if (packet.fixture) entry.fixture = true;
            if (source?.data?.submission) {
              entry.submission = submissionSummary(packet.submission, region.data.timezone);
            }
            return entry;
          }),
        };
      });

      indexCycles.push({
        cycle,
        bundle_url: bundleUrl,
        bundle_sha256: sha256Hex(bundleText),
        packet_count: cyclePackets.length,
        verification,
        ensembles: indexEnsembles,
      });
    }

    indexRegions.push({
      country: region.country,
      region: region.region,
      name: region.data.name,
      cycles: indexCycles,
    });
  }

  const index = {
    api: "v1",
    schema_version: SCHEMA_VERSION,
    generated_at: generatedAt,
    source_commit: commit,
    last_source_check: lastSourceCheck,
    links: {
      packet_schema: `../../schemas/v${SCHEMA_VERSION}/audition-packet.schema.json`,
      instruments: "vocab/instruments.json",
      parts: "vocab/parts.json",
      voice_parts: "vocab/voice-parts.json",
      verifiers: "vocab/verifiers.json",
    },
    regions: indexRegions,
  };

  return { index, bundles, packets: [...packetById.values()], vocab };
}

export async function writeBuild(outDir, compiled) {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const written = {};
  written["api/v1/index.json"] = await writeJson(join(outDir, "api/v1/index.json"), compiled.index);

  for (const [bundleUrl, { text }] of Object.entries(compiled.bundles)) {
    const rel = `api/v1/${bundleUrl}`;
    await mkdir(dirname(join(outDir, rel)), { recursive: true });
    await writeFile(join(outDir, rel), text);
    written[rel] = text;
  }

  const vocabFiles = [
    ["instruments.yaml", "instruments.json"],
    ["parts.yaml", "parts.json"],
    ["voice-parts.yaml", "voice-parts.json"],
    ["verifiers.yaml", "verifiers.json"],
  ];
  for (const [from, to] of vocabFiles) {
    const data = parse(await readFile(join(REPO_ROOT, "vocab", from), "utf8"));
    written[`api/v1/vocab/${to}`] = await writeJson(join(outDir, "api/v1/vocab", to), data);
  }

  const schemaDest = join(outDir, "schemas", `v${SCHEMA_VERSION}`, "audition-packet.schema.json");
  await copyFile(PUBLISHED_SCHEMA_PATH, schemaDest);
  written[`schemas/v${SCHEMA_VERSION}/audition-packet.schema.json`] = await readFile(schemaDest, "utf8");

  const releasesDir = join(REPO_ROOT, "schemas", "releases");
  for (const rel of await walkFiles(releasesDir)) {
    await copyFile(join(releasesDir, rel), join(outDir, "schemas", rel));
    written[`schemas/${rel}`] = await readFile(join(outDir, "schemas", rel), "utf8");
  }

  for (const name of ["index", "bundle"]) {
    const from = join(REPO_ROOT, "schemas", "api", "v1", `${name}.schema.json`);
    const to = join(outDir, "schemas", "api", "v1", `${name}.schema.json`);
    await copyFile(from, to);
    written[`schemas/api/v1/${name}.schema.json`] = await readFile(to, "utf8");
  }

  const headers = [
    "/*",
    "  Access-Control-Allow-Origin: *",
    "  Access-Control-Allow-Methods: GET, HEAD, OPTIONS",
    "  Access-Control-Allow-Headers: *",
    "",
  ].join("\n");
  await writeFile(join(outDir, "_headers"), headers);
  written._headers = headers;

  return written;
}
