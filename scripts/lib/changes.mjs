import { sourceContentHash } from "./hash.mjs";

function issue(code, file, message) {
  return { level: "error", code, file, abs: file, path: "", message };
}

function byRel(files) {
  return new Map(files.filter((file) => file.kind === "candidate" || file.kind === "ensemble").map((file) => [file.rel, file]));
}

// Compares two loaded trees. `before` and `after` are loadDataRoot results.
export function changeIssues(before, after, { releasesBefore = [], releasesAfter = [] } = {}) {
  const issues = [];
  const previous = byRel(before.files);
  const next = byRel(after.files);

  for (const [rel, file] of previous) {
    if (file.kind === "candidate" && !next.has(rel)) {
      issues.push(issue("E603", file.file, "packet file was deleted or renamed"));
    }
  }

  for (const [rel, file] of next) {
    const old = previous.get(rel);
    if (!old?.parsed || !file.parsed || !old.data || !file.data) continue;
    if (sourceContentHash(file.kind, old.data) === sourceContentHash(file.kind, file.data)) continue;

    const published = file.kind === "ensemble" || old.data.status === "published" || file.data.status === "published";
    if (published) {
      const bumped = Number(file.data.revision) > Number(old.data.revision);
      const top = file.data.changelog?.[0];
      const added = top && top.revision === file.data.revision && top.revision !== old.data.changelog?.[0]?.revision;
      if (!bumped || !added) {
        issues.push(issue("E601", file.file, "content changed, so revision must increase and the changelog must gain a matching entry"));
      }
    }

    if (old.data.provenance?.verification_status === "human_verified") {
      const lowered = file.data.provenance?.verification_status !== "human_verified";
      const updated = file.data.provenance?.verified_at && file.data.provenance.verified_at !== old.data.provenance.verified_at;
      if (!lowered && !updated) {
        issues.push(issue("E602", file.file, "content of a human_verified file changed, so verified_at must change or the status must be lowered"));
      }
    }
  }

  const beforeSet = new Set(releasesBefore);
  for (const path of releasesAfter) {
    if (beforeSet.has(path)) {
      const beforeText = releasesBefore.text?.[path];
      const afterText = releasesAfter.text?.[path];
      if (beforeText !== undefined && afterText !== undefined && beforeText !== afterText) {
        issues.push(issue("E605", path, "a released schema file must not change"));
      }
    }
  }
  for (const path of beforeSet) {
    if (!releasesAfter.includes(path)) issues.push(issue("E605", path, "a released schema file must not be removed"));
  }
  return issues;
}
