import {
  ADVISORY_WARNINGS,
  DEADLINE_SOON_DAYS,
  EXAMPLE_HOSTS,
  SHARED_HOSTS,
  STALE_OTHERWISE_DAYS,
  STALE_WITH_UPCOMING_DAYS,
} from "./config.mjs";
import {
  cycleWindow,
  datePortion,
  daysBetween,
  instantOf,
  isDateOnly,
  isDateTime,
  isIanaTimeZone,
  isRealDate,
  isRealDateTime,
  offsetMatchesZone,
} from "./dates.mjs";
import { pitchBelow, pitchNumber, transpose } from "./pitch.mjs";

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE = /(?:\+?1[\s.-]?)?(?:\([0-9]{3}\)|[0-9]{3})[\s.-][0-9]{3}[\s.-][0-9]{4}\b/;

const RECORDED = new Set(["recorded_audio", "recorded_video"]);
const END_OF_DAY = new Set(["deadline", "late_deadline", "window_closes"]);

export function findContactDetails(text) {
  const hits = [];
  if (EMAIL.test(text)) hits.push("email address");
  if (PHONE.test(text)) hits.push("phone number");
  return hits;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function pathSegments(pathname) {
  return pathname.split("/").filter(Boolean);
}

// Exact host, and the prefix path must match whole segments of the URL path.
export function urlMatchesPrefix(url, prefix) {
  let parsed;
  let allowed;
  try {
    parsed = new URL(url);
    allowed = new URL(prefix);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || allowed.protocol !== "https:") return false;
  if (parsed.hostname.toLowerCase() !== allowed.hostname.toLowerCase()) return false;
  const prefixParts = pathSegments(allowed.pathname);
  const urlParts = pathSegments(parsed.pathname);
  if (prefixParts.length > urlParts.length) return false;
  return prefixParts.every((part, index) => part === urlParts[index]);
}

export function prefixNeedsPath(prefix) {
  try {
    const allowed = new URL(prefix);
    return SHARED_HOSTS.has(allowed.hostname.toLowerCase()) && pathSegments(allowed.pathname).length === 0;
  } catch {
    return false;
  }
}

function issue(level, code, file, path, message) {
  return { level, code, file: file.file, abs: file.abs, path, message };
}

function walkDates(value, path, visit) {
  if (typeof value === "string" && (isDateOnly(value) || isDateTime(value) || /^\d{4}-\d{2}-\d{2}/.test(value))) {
    visit(value, path);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkDates(item, `${path}/${index}`, visit));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) walkDates(child, `${path}/${key}`, visit);
  }
}

function checkCalendar(file, data, report) {
  walkDates(data, "", (value, path) => {
    if (isDateOnly(value) || DATE_LIKE.test(value)) {
      if (isDateOnly(value) && !isRealDate(value)) report("E301", path, "is not a real calendar date");
      else if (isDateTime(value) && !isRealDateTime(value)) report("E301", path, "is not an RFC 3339 datetime with an explicit offset");
      else if (!isDateOnly(value) && !isDateTime(value) && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
        report("E301", path, "is not an RFC 3339 datetime with an explicit offset");
      }
    }
  });
}

const DATE_LIKE = /^\d{4}-\d{2}-\d{2}/;

function provenanceBlocks(file) {
  if (!file.data || typeof file.data !== "object") return [];
  if (file.kind === "candidate" || file.kind === "ensemble" || file.kind === "region") {
    return file.data.provenance ? [{ path: "/provenance", value: file.data.provenance }] : [];
  }
  return [];
}

function checkProvenance(file, context, report, warn) {
  for (const block of provenanceBlocks(file)) {
    const provenance = block.value;
    if (!provenance || typeof provenance !== "object") continue;
    const sources = Array.isArray(provenance.sources) ? provenance.sources : [];
    if (sources.length === 0) report("E401", `${block.path}/sources`, "must list at least one source");
    sources.forEach((source, index) => {
      const path = `${block.path}/sources/${index}`;
      if (!source || typeof source !== "object") return;
      if (source.kind === "email") {
        if (!source.received_from_org || !source.received_at) {
          report("E401", path, "email source needs received_from_org and received_at");
        }
      } else if (typeof source.url !== "string" || !source.url.startsWith("https://")) {
        report("E401", `${path}/url`, "must be an https URL");
      }
      if (source.sha256 !== undefined) {
        if (!/^[a-f0-9]{64}$/.test(source.sha256)) report("E403", `${path}/sha256`, "must be 64 lowercase hex characters");
        if (!source.hash_basis) report("E403", `${path}/hash_basis`, "is required when sha256 is present");
      }
      for (const key of ["url", "archived_url"]) {
        if (!source[key]) continue;
        const host = hostOf(source[key]);
        if (context.underFixtures) {
          if (!host || !EXAMPLE_HOSTS.has(host)) report("E405", `${path}/${key}`, "fixture sources may use only example.org, example.com or example.net");
        } else if (host && EXAMPLE_HOSTS.has(host)) {
          report("E405", `${path}/${key}`, "files under data/ must not use an example host");
        }
        const prefixes = context.prefixesFor(file);
        if (prefixes && !prefixes.some((prefix) => urlMatchesPrefix(source[key], prefix))) {
          report("E402", `${path}/${key}`, "does not match any allowed source prefix for this region");
        }
      }
      if (source.kind === "pdf" && !source.sha256) warn("W805", `${path}/sha256`, "PDF source has no sha256");
      if (source.kind === "email" || source.access === "member_gated") {
        warn("W806", path, source.kind === "email" ? "source was received by email" : "source is member-gated");
      }
    });

    const status = provenance.verification_status;
    if (status === "llm_extracted" && !provenance.extraction) {
      report("E404", `${block.path}/extraction`, "is required when verification_status is llm_extracted");
    }
    if (status === "human_verified") {
      for (const key of ["verified_by", "verified_at", "verified_via", "independent_review"]) {
        if (provenance[key] === undefined) report("E404", `${block.path}/${key}`, "is required when verification_status is human_verified");
      }
    }
    if (status === "unverified") {
      for (const key of ["extraction", "verified_by", "verified_at", "verified_via", "independent_review"]) {
        if (provenance[key] !== undefined) report("E404", `${block.path}/${key}`, "must be absent when verification_status is unverified");
      }
    }
    if (provenance.verified_by) {
      const verifier = context.verifiers.find((entry) => entry.id === provenance.verified_by);
      const regionCode = `${file.country}/${file.region}`;
      const ensembleType = context.ensembleTypeFor(file);
      const covered = verifier?.scope?.some(
        (scope) => scope.region === regionCode && (!ensembleType || scope.ensemble_types?.includes(ensembleType)),
      );
      if (!verifier || !covered) {
        report("E407", `${block.path}/verified_by`, `verifier "${provenance.verified_by}" is not listed for this region and ensemble type`);
      }
    }
    if (provenance.retrieved_at && isRealDateTime(provenance.retrieved_at)) {
      if (new Date(provenance.retrieved_at) > context.now) {
        report("E306", `${block.path}/retrieved_at`, "must not be in the future");
      }
    }
    if (provenance.verified_at && provenance.retrieved_at && isRealDateTime(provenance.verified_at) && isRealDateTime(provenance.retrieved_at)) {
      if (new Date(provenance.verified_at) < new Date(provenance.retrieved_at)) {
        report("E306", `${block.path}/verified_at`, "must not be before retrieved_at");
      }
    }
  }
}

function checkChangelog(file, report) {
  const changelog = file.data?.changelog;
  if (!Array.isArray(changelog) || changelog.length === 0) return;
  if (changelog[0]?.revision !== file.data.revision) {
    report("E306", "/changelog/0/revision", "newest changelog entry must match revision");
  }
  for (let i = 1; i < changelog.length; i += 1) {
    if (!(changelog[i - 1].revision > changelog[i].revision)) {
      report("E306", `/changelog/${i}/revision`, "changelog must run newest first");
    }
    if (changelog[i - 1].date < changelog[i].date) {
      report("E306", `/changelog/${i}/date`, "changelog must run newest first");
    }
  }
}

function checkFixtureFlag(file, context, report) {
  const flagged = file.data?.fixture === true;
  if (context.underFixtures) {
    if (!flagged) report("E405", "/fixture", "files under fixtures/ must set fixture: true");
    if (file.kind !== "region" && file.data?.provenance?.verification_status && file.data.provenance.verification_status !== "unverified") {
      report("E405", "/provenance/verification_status", "fixtures must be unverified");
    }
    if (file.kind === "region" && file.data?.provenance?.verification_status !== "unverified") {
      report("E405", "/provenance/verification_status", "fixtures must be unverified");
    }
  } else if (flagged) {
    report("E405", "/fixture", "files under data/ must not set fixture: true");
  }
}

function submissionDates(submission) {
  const dates = [];
  if (!submission || typeof submission !== "object") return dates;
  if (submission.deadline) dates.push(["/submission/deadline", submission.deadline, true]);
  if (submission.late_deadline) dates.push(["/submission/late_deadline", submission.late_deadline, true]);
  for (const [index, entry] of (submission.key_dates ?? []).entries()) {
    if (entry?.date) dates.push([`/submission/key_dates/${index}/date`, entry.date, END_OF_DAY.has(entry.kind)]);
  }
  return dates;
}

function checkSubmission(file, submission, cycle, regionZone, report, warn, context) {
  if (!submission || typeof submission !== "object") return;
  const zone = submission.timezone ?? regionZone;
  if (submission.timezone && !isIanaTimeZone(submission.timezone)) {
    report("E302", "/submission/timezone", "is not a valid IANA time zone");
  }
  const announced = submission.deadline_status === "announced";
  const deadlineNull = submission.deadline == null;
  if (announced === deadlineNull) {
    report("E303", "/submission/deadline", "must be set when deadline_status is announced, and null otherwise");
  }
  if (submission.deadline_status === "conflicting") warn("W807", "/submission/deadline_status", "deadline is conflicting");

  const window = cycleWindow(cycle);
  for (const [path, value, endOfDay] of submissionDates(submission)) {
    if (isDateTime(value) && zone && isIanaTimeZone(zone) && isRealDateTime(value) && !offsetMatchesZone(value, zone)) {
      report("E302", path, `offset does not match ${zone} on that date`);
    }
    const day = datePortion(value);
    if (window && day && (day < window.start || day > window.end)) {
      report("E305", path, `must fall between ${window.start} and ${window.end}`);
    }
    void endOfDay;
  }

  const opens = (submission.key_dates ?? []).find((entry) => entry.kind === "registration_opens");
  const windowOpens = (submission.key_dates ?? []).find((entry) => entry.kind === "window_opens");
  const windowCloses = (submission.key_dates ?? []).find((entry) => entry.kind === "window_closes");
  const event = (submission.key_dates ?? []).find((entry) => entry.kind === "event" || entry.kind === "audition_day");
  const at = (value, end) => (zone && isIanaTimeZone(zone) ? instantOf(value, zone, end) : null);
  if (opens && submission.deadline && at(opens.date, false) && at(submission.deadline, true) && at(opens.date, false) > at(submission.deadline, true)) {
    report("E304", "/submission/deadline", "must not be before registration opens");
  }
  if (submission.deadline && submission.late_deadline && at(submission.deadline, true) && at(submission.late_deadline, true) && at(submission.deadline, true) > at(submission.late_deadline, true)) {
    report("E304", "/submission/late_deadline", "must not be before the deadline");
  }
  if (windowOpens && windowCloses && at(windowOpens.date, false) && at(windowCloses.date, true) && at(windowOpens.date, false) > at(windowCloses.date, true)) {
    report("E304", "/submission/key_dates", "window must open before it closes");
  }
  if (submission.deadline && event && at(submission.deadline, true) && at(event.date, true) && at(submission.deadline, true) > at(event.date, true)) {
    report("E304", "/submission/deadline", "must be on or before the event");
  }

  const formats = submission.formats ?? [];
  if (formats.some((format) => RECORDED.has(format))) {
    if (!submission.portal_url) report("E506", "/submission/portal_url", "is required for a recorded format");
    if (!submission.recording) report("E506", "/submission/recording", "is required for a recorded format");
  }
  for (const key of ["backing_track", "click_track", "accompaniment"]) {
    if (submission[key]?.policy === "unspecified") warn("W804", `/submission/${key}/policy`, "policy is unspecified");
  }

  if (submission.deadline && context.packetStatus !== "human_verified") {
    const deadline = zone && isIanaTimeZone(zone) ? instantOf(submission.deadline, zone, true) : null;
    if (deadline) {
      const days = daysBetween(context.now, deadline);
      if (days >= 0 && days <= DEADLINE_SOON_DAYS) {
        warn("W802", "/submission/deadline", "deadline is within 14 days and the packet is not human_verified");
      }
    }
  }
}

function upcomingKeyDate(submission, zone, now) {
  const values = [];
  if (submission?.deadline) values.push([submission.deadline, true]);
  if (submission?.late_deadline) values.push([submission.late_deadline, true]);
  for (const entry of submission?.key_dates ?? []) values.push([entry.date, END_OF_DAY.has(entry.kind)]);
  return values.some(([value, end]) => {
    const instant = zone && isIanaTimeZone(zone) ? instantOf(value, zone, end) : null;
    return instant && instant > now;
  });
}

function checkFreshness(file, submission, zone, context, warn) {
  const retrieved = file.data?.provenance?.retrieved_at;
  if (!retrieved || !isRealDateTime(retrieved)) return;
  const age = daysBetween(new Date(retrieved), context.now);
  const upcoming = upcomingKeyDate(submission, zone, context.now);
  if (upcoming && age > STALE_WITH_UPCOMING_DAYS) {
    warn("W801", "/provenance/retrieved_at", "retrieved_at is older than 30 days and a key date is still ahead");
  } else if (!upcoming && age > STALE_OTHERWISE_DAYS) {
    warn("W801", "/provenance/retrieved_at", "retrieved_at is older than 180 days");
  }
}

function temposOf(requirement) {
  const tempos = [];
  if (requirement.tempo) tempos.push(["/tempo", requirement.tempo]);
  for (const [index, item] of (requirement.items ?? []).entries()) {
    if (item?.tempo) tempos.push([`/items/${index}/tempo`, item.tempo]);
  }
  return tempos;
}

function checkTempo(tempo, path, report) {
  for (const key of ["bpm", "bpm_min", "bpm_max"]) {
    if (tempo[key] !== undefined && (tempo[key] < 20 || tempo[key] > 400)) {
      report("E502", `${path}/${key}`, "must be between 20 and 400");
    }
  }
  if (tempo.bpm_min !== undefined && tempo.bpm_max !== undefined && !(tempo.bpm_min < tempo.bpm_max)) {
    report("E502", path, "bpm_min must be below bpm_max");
  }
}

function checkCuts(requirement, path, report) {
  if (!requirement.cuts_status) return;
  const cuts = requirement.cuts ?? [];
  if (requirement.cuts_status === "published" && cuts.length === 0) {
    report("E501", `${path}/cuts`, "cuts_status published needs at least one cut");
  }
  if (requirement.cuts_status === "entire" && cuts.length > 0) {
    report("E501", `${path}/cuts`, "cuts_status entire must not list cuts");
  }
  cuts.forEach((cut, index) => {
    if (cut?.from?.measure !== undefined && cut?.to?.measure !== undefined && cut.from.measure > cut.to.measure) {
      report("E501", `${path}/cuts/${index}`, "start measure must not be after the end measure");
    }
  });
}

function availableUnits(requirement, unit) {
  if (unit === "item") return requirement.items?.length ?? 0;
  const tonics = new Set();
  for (const item of requirement.items ?? []) for (const tonic of item.tonics ?? []) tonics.add(tonic);
  return tonics.size;
}

function listedTonics(requirement) {
  const tonics = new Set();
  for (const item of requirement.items ?? []) for (const tonic of item.tonics ?? []) tonics.add(tonic);
  return tonics;
}

function checkPerform(requirement, path, report) {
  const perform = requirement.perform;
  if (!perform) return;
  if (perform.mode === "choose_n") {
    if (!perform.chosen_by) report("E503", `${path}/perform/chosen_by`, "is required for choose_n");
    if (!perform.option_sets && (perform.count === undefined || !perform.unit)) {
      report("E503", `${path}/perform`, "choose_n needs count and unit, or option_sets");
    }
    if (perform.count !== undefined && perform.unit && perform.count > availableUnits(requirement, perform.unit)) {
      report("E503", `${path}/perform/count`, "must not exceed the available units");
    }
    const listed = listedTonics(requirement);
    for (const [index, set] of (perform.option_sets ?? []).entries()) {
      for (const tonic of set) {
        if (!listed.has(tonic)) report("E503", `${path}/perform/option_sets/${index}`, `tonic ${tonic} is not listed in items`);
      }
    }
  }
  if (perform.mode === "announced" && !perform.revealed) {
    report("E503", `${path}/perform/revealed`, "is required when the choice is announced");
  }
}

function checkSolo(requirement, path, report) {
  if (requirement.type !== "solo") return;
  if (requirement.mode === "assigned" && !requirement.work) report("E503", `${path}/work`, "assigned solo needs a work");
  if (requirement.mode === "assigned" && requirement.list) report("E503", `${path}/list`, "assigned solo must not have a list");
  if (requirement.mode === "from_list" && !requirement.list) report("E503", `${path}/list`, "from_list solo needs a list");
  if (requirement.mode === "from_list" && requirement.work) report("E503", `${path}/work`, "from_list solo must not have a work");
  if (requirement.mode === "free_choice" && (requirement.work || requirement.list)) {
    report("E503", path, "free_choice solo must not name a work or a list");
  }
}

function checkRanges(requirement, path, report) {
  if (requirement.type === "scales" && !requirement.pitch_reference) {
    report("E504", `${path}/pitch_reference`, "scales must state pitch_reference");
  }
  if (requirement.type === "vocal_range" && requirement.low && requirement.high && !pitchBelow(requirement.low, requirement.high)) {
    report("E504", path, "low must be below high");
  }
  for (const [index, item] of (requirement.items ?? []).entries()) {
    if (item.range && item.contour) report("E504", `${path}/items/${index}`, "must not have both range and contour");
    if (item.range && !pitchBelow(item.range.low, item.range.high)) {
      report("E504", `${path}/items/${index}/range`, "low must be below high");
    }
  }
}

function writtenPitches(requirement, instrument) {
  const pitches = [];
  for (const item of requirement.items ?? []) {
    if (item.range) pitches.push(item.range.low, item.range.high);
    if (item.contour) pitches.push(...item.contour);
  }
  if (requirement.pitch_reference === "concert" && instrument?.sounds_semitones) {
    return pitches.map((pitch) => transpose(pitch, -instrument.sounds_semitones)).filter(Boolean);
  }
  return pitches;
}

function checkWrittenRange(requirement, packet, context, path, warn) {
  if (requirement.type !== "scales") return;
  const ids = requirement.applies_to ?? packet.candidate.instruments ?? [];
  for (const id of ids) {
    const instrument = context.instruments.get(id);
    if (!instrument?.written_range) continue;
    for (const pitch of writtenPitches(requirement, instrument)) {
      const value = pitchNumber(pitch);
      const low = pitchNumber(instrument.written_range.low);
      const high = pitchNumber(instrument.written_range.high);
      if (value !== null && low !== null && high !== null && (value < low || value > high)) {
        warn("W803", path, `${pitch} is outside the written range of ${id}`);
        return;
      }
    }
  }
}

function checkRequirementIds(requirements, report) {
  const seen = new Set();
  for (const [index, requirement] of (requirements ?? []).entries()) {
    if (!requirement?.id) continue;
    if (seen.has(requirement.id)) report("E105", `/requirements/${index}/id`, `requirement id "${requirement.id}" is duplicated`);
    seen.add(requirement.id);
  }
}

function checkGroups(packet, report) {
  const requirements = new Map((packet.requirements ?? []).map((requirement) => [requirement.id, requirement]));
  const claimed = new Map();
  const groupIds = new Set();
  for (const [index, group] of (packet.selection_groups ?? []).entries()) {
    if (groupIds.has(group.id)) report("E105", `/selection_groups/${index}/id`, `group id "${group.id}" is duplicated`);
    groupIds.add(group.id);
    const options = group.options ?? [];
    if (group.choose > options.length) report("E203", `/selection_groups/${index}/choose`, "must not exceed the number of options");
    if (group.choose < options.length && !group.chosen_by) {
      report("E203", `/selection_groups/${index}/chosen_by`, "is required when choose is smaller than the number of options");
    }
    for (const option of options) {
      for (const id of option) {
        if (!requirements.has(id)) report("E203", `/selection_groups/${index}/options`, `requirement "${id}" does not exist`);
        if (claimed.has(id)) report("E203", `/selection_groups/${index}/options`, `requirement "${id}" belongs to more than one group`);
        claimed.set(id, group.id);
      }
    }
  }
}

function stageOf(requirement, packet) {
  if (requirement.stage) return requirement.stage;
  return packet.pathway?.stages?.find((stage) => stage.role === "audition")?.id ?? "";
}

function checkWeights(packet, report) {
  if (packet.requirements_status !== "complete") return;
  const grouped = new Map();
  for (const group of packet.selection_groups ?? []) {
    for (const option of group.options ?? []) for (const id of option) grouped.set(id, group);
  }
  const stages = new Set((packet.requirements ?? []).map((requirement) => stageOf(requirement, packet)));
  for (const group of packet.selection_groups ?? []) {
    const member = (packet.requirements ?? []).find((requirement) => grouped.get(requirement.id) === group);
    if (member) stages.add(stageOf(member, packet));
  }
  for (const stage of stages) {
    const stageRequirements = (packet.requirements ?? []).filter((requirement) => stageOf(requirement, packet) === stage);
    const stageGroups = (packet.selection_groups ?? []).filter((group) => {
      const member = (packet.requirements ?? []).find((requirement) => (group.options ?? []).flat().includes(requirement.id));
      return member && stageOf(member, packet) === stage;
    });
    const weighted = stageRequirements.some((requirement) => requirement.weight_percent !== undefined) || stageGroups.some((group) => group.weight_percent !== undefined);
    if (!weighted) continue;
    let total = 0;
    for (const requirement of stageRequirements) {
      const group = grouped.get(requirement.id);
      if (group) {
        if (group.weight_percent !== undefined && requirement.weight_percent !== undefined) {
          report("E206", `/requirements`, `requirement "${requirement.id}" is inside a weighted group and must not carry its own weight`);
        }
        continue;
      }
      total += requirement.weight_percent ?? 0;
    }
    for (const group of stageGroups) total += group.weight_percent ?? 0;
    if (Math.abs(total - 100) > 0.001) {
      report("E206", "/requirements", `weights for stage "${stage || "audition"}" total ${total}, not 100`);
    }
  }
}

function expectedRotation(scheme, cycle) {
  const anchorYear = Number(scheme.anchor.cycle.slice(0, 4));
  const year = Number(cycle.slice(0, 4));
  const index = scheme.positions.indexOf(scheme.anchor.position);
  if (index < 0) return null;
  const length = scheme.positions.length;
  return scheme.positions[(((index + (year - anchorYear)) % length) + length) % length];
}

export function checkFile(file, context) {
  const issues = [];
  if (!file.parsed || !file.data || typeof file.data !== "object") return issues;
  const report = (code, path, message) => issues.push(issue("error", code, file, path, message));
  const warn = (code, path, message) => issues.push(issue("warning", code, file, path, message));

  checkCalendar(file, file.data, report);
  checkFixtureFlag(file, context, report);
  checkProvenance(file, context, report, warn);
  if (file.kind === "candidate" || file.kind === "ensemble") checkChangelog(file, report);

  if (file.kind === "region") {
    if (file.data.timezone && !isIanaTimeZone(file.data.timezone)) {
      report("E302", "/timezone", "is not a valid IANA time zone");
    }
    for (const [index, prefix] of (file.data.allowed_source_prefixes ?? []).entries()) {
      if (prefixNeedsPath(prefix)) report("E402", `/allowed_source_prefixes/${index}`, "a shared host must include a path");
    }
    const window = null;
    void window;
  }

  const cycle = file.cycle;
  if (cycle) {
    const window = cycleWindow(cycle);
    if (!window || window.second !== window.first + 1) report("E106", "", "cycle years must be consecutive");
  }

  const region = context.regions.get(`${file.country}/${file.region}`);
  if (file.kind === "ensemble") {
    checkSubmission(file, file.data.submission, cycle, region?.data?.timezone, report, warn, { ...context, packetStatus: file.data.provenance?.verification_status });
    checkFreshness(file, file.data.submission, file.data.submission?.timezone ?? region?.data?.timezone, context, warn);
  }
  if (file.kind === "candidate") {
    checkRequirementIds(file.data.requirements, report);
    if (file.data.submission) {
      checkSubmission(file, file.data.submission, cycle, region?.data?.timezone, report, warn, { ...context, packetStatus: file.data.provenance?.verification_status });
    }
  }
  if (file.kind === "region") checkFreshness(file, null, file.data.timezone, context, warn);
  return issues;
}

export function checkPacket(file, packet, context) {
  const issues = [];
  const report = (code, path, message) => issues.push(issue("error", code, file, path, message));
  const warn = (code, path, message) => issues.push(issue("warning", code, file, path, message));
  const regionCode = `${packet.country}/${packet.region}`;
  const regionEntry = context.vocabRegions.get(regionCode);
  if (!regionEntry) report("E106", "", `region ${regionCode} is not in vocab/regions.yaml`);
  else if (regionEntry.reserved && !context.underFixtures) report("E106", "", `region ${regionCode} is reserved for fixtures`);

  const instruments = new Set((packet.candidate.instruments ?? []).map((id) => id));
  for (const id of packet.candidate.instruments ?? []) {
    if (!context.instruments.has(id)) report("E201", "/candidate/instruments", `unknown instrument "${id}"`);
  }
  for (const id of packet.candidate.voice_parts ?? []) {
    if (!context.voiceParts.has(id)) report("E201", "/candidate/voice_parts", `unknown voice part "${id}"`);
  }
  if (packet.candidate.part && !context.parts.has(packet.candidate.part)) {
    report("E201", "/candidate/part", `unknown part "${packet.candidate.part}"`);
  }
  if ((packet.candidate.voice_parts ?? []).length && packet.ensemble_type !== "choir") {
    report("E505", "/candidate/voice_parts", "voice parts appear only in choir packets");
  }

  const requirementIds = new Set((packet.requirements ?? []).map((requirement) => requirement.id));
  const stageIds = new Set((packet.pathway?.stages ?? []).map((stage) => stage.id));
  for (const [index, requirement] of (packet.requirements ?? []).entries()) {
    const path = `/requirements/${index}`;
    for (const id of requirement.applies_to ?? []) {
      if (!instruments.has(id)) report("E201", `${path}/applies_to`, `"${id}" is not one of the candidate's instruments`);
    }
    if (requirement.stage && !stageIds.has(requirement.stage)) {
      report("E205", `${path}/stage`, `stage "${requirement.stage}" is not in the pathway`);
    }
    if (requirement.within && !requirementIds.has(requirement.within)) {
      report("E205", `${path}/within`, `requirement "${requirement.within}" does not exist`);
    }
    if (requirement.type === "rudiments") {
      const percussion = [...instruments].some((id) => {
        const instrument = context.instruments.get(id);
        return instrument?.family === "percussion" || id === "drum-set";
      });
      if (!percussion) report("E505", path, "rudiments require a percussion instrument");
    }
    if (requirement.type === "other") warn("W804", `${path}/type`, "requirement type is other");
    for (const key of ["backing_track", "click_track", "accompaniment"]) {
      if (requirement[key]?.policy === "unspecified") warn("W804", `${path}/${key}/policy`, "policy is unspecified");
    }
    for (const [tempoPath, tempo] of temposOf(requirement)) checkTempo(tempo, `${path}${tempoPath}`, report);
    checkCuts(requirement, path, report);
    checkPerform(requirement, path, report);
    checkSolo(requirement, path, report);
    checkRanges(requirement, path, report);
    checkWrittenRange(requirement, packet, context, path, warn);
  }

  checkGroups(packet, report);
  checkWeights(packet, report);

  for (const feed of packet.feeds ?? []) {
    if (!context.ensembleIds.has(`${packet.country}/${packet.region}/${packet.cycle}/${feed}`)) {
      report("E205", "/feeds", `ensemble "${feed}" does not exist in this region and cycle`);
    }
  }
  for (const id of packet.superseded_by ?? []) {
    if (!context.packetIds.has(id)) report("E205", "/superseded_by", `packet "${id}" does not exist`);
  }
  if (packet.rotation?.previous_occurrence && !context.packetIds.has(packet.rotation.previous_occurrence)) {
    report("E205", "/rotation/previous_occurrence", `packet "${packet.rotation.previous_occurrence}" does not exist`);
  }
  if (packet.rotation) {
    const scheme = (context.regionFile?.data?.rotations ?? []).find((entry) => entry.scheme === packet.rotation.scheme);
    if (scheme) {
      const expected = expectedRotation(scheme, packet.cycle);
      if (expected && expected !== packet.rotation.position) {
        warn("W808", "/rotation/position", `rotation position differs from ${expected}, the position counted from the anchor`);
      }
    }
  }

  if (packet.status === "projected") {
    if (!packet.rotation) report("E406", "/rotation", "a projected packet needs a rotation");
    if (packet.verification_status === "human_verified") report("E406", "/verification_status", "a projected packet must not be human_verified");
  }

  const formats = packet.submission?.formats ?? [];
  const nominationOnly = formats.length === 1 && formats[0] === "director_nomination";
  if (packet.requirements_status === "not_announced" && (packet.requirements ?? []).length > 0) {
    report("E506", "/requirements", "must be empty when requirements_status is not_announced");
  } else if (packet.requirements_status !== "not_announced" && !nominationOnly && (packet.requirements ?? []).length === 0) {
    report("E506", "/requirements", "must not be empty");
  }

  checkSubmission(file, packet.submission, packet.cycle, packet.submission?.timezone, report, warn, {
    ...context,
    packetStatus: packet.verification_status,
  });
  checkFreshness(file, packet.submission, packet.submission?.timezone, context, warn);

  if (packet.submission?.timezone && !isIanaTimeZone(packet.submission.timezone)) {
    report("E302", "/submission/timezone", "is not a valid IANA time zone");
  }

  return issues;
}

export function checkClaims(files) {
  const issues = [];
  const groups = new Map();
  for (const file of files.filter((entry) => entry.kind === "candidate" && entry.parsed && entry.data?.status !== "withdrawn")) {
    const key = `${file.country}/${file.region}/${file.cycle}/${file.ensembleId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  for (const group of groups.values()) {
    const claimed = new Map();
    for (const file of group) {
      const part = file.data.candidate?.part ?? "";
      for (const id of [...(file.data.candidate?.instruments ?? []), ...(file.data.candidate?.voice_parts ?? [])]) {
        const claim = `${id}|${part}`;
        if (claimed.has(claim)) {
          issues.push(issue("error", "E202", file, "/candidate", `claims ${id}${part ? ` (${part})` : ""}, which ${claimed.get(claim)} already claims`));
        } else {
          claimed.set(claim, file.rel);
        }
      }
    }
  }
  return issues;
}

export function checkPacketIds(files) {
  const issues = [];
  const seen = new Map();
  for (const file of files.filter((entry) => entry.kind === "candidate" && entry.parsed && entry.data?.id)) {
    if (seen.has(file.data.id)) {
      issues.push(issue("error", "E105", file, "/id", `packet id "${file.data.id}" is duplicated`));
    } else {
      seen.set(file.data.id, file.rel);
    }
  }
  return issues;
}

export function promoteWarnings(issues, strict) {
  if (!strict) return issues;
  return issues.map((entry) =>
    entry.level === "warning" && !ADVISORY_WARNINGS.has(entry.code) ? { ...entry, level: "error" } : entry,
  );
}
