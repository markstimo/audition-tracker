import { requirementDisplay } from "./display.mjs";

const RANK = { unverified: 0, llm_extracted: 1, human_verified: 2 };

const compact = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

function withSourceUrls(provenance) {
  const { verification_status, retrieved_at, sources, ...rest } = provenance;
  const source_urls = sources.filter((source) => source.url).map((source) => source.url);
  return { verification_status, retrieved_at, sources, source_urls, ...rest };
}

export function weaker(a, b) {
  return RANK[a] <= RANK[b] ? a : b;
}

// Merges one candidate file with its ensemble and region files. Inheritance is
// one level: a candidate's submission or feeds replaces the ensemble's whole value.
export function resolvePacket({ region, ensemble, candidate, place, vocab }) {
  const issues = [];
  const authority = region.authorities.find((entry) => entry.id === ensemble.authority);
  if (!authority) {
    issues.push({ code: "E205", target: "ensemble", path: "/authority", message: `authority "${ensemble.authority}" is not listed in _region.yaml` });
  }

  let rotation;
  if (candidate.rotation) {
    const scheme = (region.rotations ?? []).find((entry) => entry.scheme === candidate.rotation.scheme);
    if (!scheme) {
      issues.push({ code: "E204", target: "candidate", path: "/rotation/scheme", message: `rotation scheme "${candidate.rotation.scheme}" is not defined in _region.yaml` });
    } else if (!scheme.positions.includes(candidate.rotation.position)) {
      issues.push({
        code: "E204",
        target: "candidate",
        path: "/rotation/position",
        message: `rotation position "${candidate.rotation.position}" is not one of ${scheme.positions.join(", ")}`,
      });
    } else {
      rotation = { ...candidate.rotation, length: scheme.positions.length };
    }
  }
  if (issues.length) return { issues };

  const names = (list) => new Map(list.map((entry) => [entry.id, entry.name]));
  const instrumentNames = names(vocab.instruments);
  const voicePartNames = names(vocab.voiceParts);
  const stageNames = names(ensemble.pathway.stages);
  const requirementTitles = names(candidate.requirements.map((r) => ({ id: r.id, name: r.title })));
  const context = {
    instrumentName: (id) => instrumentNames.get(id) ?? id,
    voicePartName: (id) => voicePartNames.get(id) ?? id,
    stageName: (id) => stageNames.get(id) ?? id,
    requirementTitle: (id) => requirementTitles.get(id) ?? id,
  };

  const submission = candidate.submission ?? ensemble.submission;
  const packet = compact({
    schema_version: candidate.schema_version,
    id: candidate.id,
    fixture: candidate.fixture ?? false,
    country: place.country,
    region: place.region,
    cycle: place.cycle,
    ensemble_id: place.ensembleId,
    ensemble_type: ensemble.ensemble_type,
    level: ensemble.level,
    status: candidate.status,
    superseded_by: candidate.superseded_by,
    requirements_status: candidate.requirements_status,
    revision: candidate.revision,
    changelog: candidate.changelog,
    ensemble_revision: ensemble.revision,
    ensemble_changelog: ensemble.changelog,
    authority,
    ensemble: ensemble.ensemble,
    feeds: candidate.feeds ?? ensemble.feeds ?? [],
    candidate: candidate.candidate,
    pathway: ensemble.pathway,
    eligibility: ensemble.eligibility,
    equipment: candidate.equipment,
    rotation,
    requirements: candidate.requirements.map((r) => ({ ...r, display: requirementDisplay(r, context) })),
    selection_groups: candidate.selection_groups ?? [],
    submission: { ...submission, timezone: submission.timezone ?? region.timezone },
    provenance: withSourceUrls(candidate.provenance),
    ensemble_provenance: withSourceUrls(ensemble.provenance),
    verification_status: weaker(candidate.provenance.verification_status, ensemble.provenance.verification_status),
  });
  return { issues, packet };
}
