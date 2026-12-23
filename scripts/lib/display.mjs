// Builds the plain-English `display` text for a requirement from its
// structured fields only. Free-text `notes` are never included.

const words = (value) => value.replaceAll("_", " ");
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;

// Comma lists take no serial comma ("C, F and G"); other separators repeat
// before the conjunction ("x; y; and z").
function joinList(items, conjunction = "and", separator = ",") {
  if (items.length <= 1) return items[0] ?? "";
  const last = separator === "," ? ` ${conjunction} ` : `${separator} ${conjunction} `;
  return `${items.slice(0, -1).join(`${separator} `)}${last}${items.at(-1)}`;
}

function sentence(text) {
  if (!text) return "";
  const trimmed = capitalize(text.trim());
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export function tempoText(tempo) {
  if (!tempo) return "";
  const unit = tempo.beat_unit ? words(tempo.beat_unit) : "";
  let value = "";
  if (tempo.bpm !== undefined) value = `${unit} = ${tempo.bpm}`;
  else if (tempo.bpm_min !== undefined) value = `${unit} = ${tempo.bpm_min} to ${tempo.bpm_max}`;
  if (value && tempo.strictness === "minimum") value = `at least ${value}`;
  if (value && tempo.strictness === "suggested") value = `${value} (suggested)`;
  return [tempo.marking, value].filter(Boolean).join(", ");
}

function workText(work) {
  if (!work) return "";
  return work.composer ? `${work.title} by ${work.composer}` : work.title;
}

function locatorText(locator) {
  if (!locator) return "";
  const parts = [];
  if (locator.number) parts.push(/^[0-9]/.test(locator.number) ? `No. ${locator.number}` : locator.number);
  if (locator.movement) parts.push(locator.movement);
  if (locator.section_title) parts.push(locator.section_title);
  if (locator.pages) parts.push(`${/[-,–]/.test(locator.pages) ? "pp." : "p."} ${locator.pages}`);
  return parts.join(", ");
}

function pointText(point) {
  const parts = [];
  if (point.measure !== undefined) {
    parts.push(`${point.pickup ? "the pickup to " : ""}m. ${point.measure}${point.beat !== undefined ? ` beat ${point.beat}` : ""}`);
  }
  if (point.rehearsal) parts.push(`rehearsal ${point.rehearsal}`);
  if (point.descriptor) parts.push(point.descriptor);
  return parts.join(", ");
}

function cutsText(requirement) {
  switch (requirement.cuts_status) {
    case "entire":
      return "the whole piece";
    case "announced_later":
      return "cuts to be announced";
    case "judge_selected":
      return "passages chosen by the judge";
    default:
      return (requirement.cuts ?? [])
        .map((cut) => `${cut.label ? `${cut.label}, ` : ""}from ${pointText(cut.from)} to ${pointText(cut.to)}`)
        .join("; ");
  }
}

function scaleItemText(item) {
  const name = item.scale === "other" ? "scale" : `${words(item.scale)} scale`;
  let text = item.tonics ? `${name}s on ${joinList(item.tonics)}` : name;
  if (item.octaves) text += `, ${plural(item.octaves, "octave")}`;
  if (item.range) text += `, from ${item.range.low} to ${item.range.high}`;
  if (item.contour) text += `, through ${joinList(item.contour)} in that order`;
  const extras = [tempoText(item.tempo), item.articulation, item.rhythm_pattern].filter(Boolean);
  if (extras.length) text += ` (${extras.join("; ")})`;
  return text;
}

const CHOOSER = { judge: "the judge", student: "the student", director: "the director", draw: "a random draw" };
const REVEALED = { in_room: " in the audition room", day_of: " on the audition day" };

function performText(perform) {
  if (!perform || perform.mode === "all") return "";
  const revealed =
    perform.revealed === "scheduled"
      ? perform.revealed_on ? ` on ${perform.revealed_on}` : " on a scheduled date"
      : REVEALED[perform.revealed] ?? "";
  const chooser = CHOOSER[perform.chosen_by];
  if (perform.mode === "announced") return `To be announced${revealed}`;
  if (perform.option_sets) {
    const byChooser = `${chooser ? `, chosen by ${chooser}` : ""}${revealed}`;
    if (perform.option_sets.every((set) => set.length === 1)) {
      return `Perform one of ${joinList(perform.option_sets.flat(), "or")}${byChooser}`;
    }
    return `Perform one of these sets: ${joinList(perform.option_sets.map((set) => joinList(set)), "or", ";")}${byChooser}`;
  }
  const noun = perform.unit === "tonic" ? "scale" : "item";
  return `${chooser ?? "Someone"} picks ${plural(perform.count ?? 1, noun)}${revealed}`;
}

const PERFORMED_WITH = {
  alone: "Unaccompanied",
  accompanist: "With an accompanist",
  backing_track: "With a backing track",
  quartet: "Sung in a quartet",
  school_ensemble: "With the student's school ensemble",
};

function policyText(label, policy) {
  if (!policy) return "";
  const phrase = {
    required: `${label} required`,
    permitted: `${label} allowed`,
    prohibited: `No ${label.toLowerCase()}`,
  }[policy.policy];
  if (!phrase) return "";
  return policy.source ? `${phrase}: ${policy.source}` : phrase;
}

function mainText(requirement, context) {
  const r = requirement;
  switch (r.type) {
    case "scales":
      return [
        joinList(r.items.map(scaleItemText), "and", ";"),
        `${capitalize(r.pitch_reference)} pitch`,
        tempoText(r.tempo) && `Tempo ${tempoText(r.tempo)}`,
        r.articulation,
        r.rhythm_pattern && `Rhythm: ${r.rhythm_pattern}`,
        r.memorized === true ? "From memory" : r.memorized === false ? "Music may be used" : "",
      ];
    case "rudiments":
      return [
        `Rudiments: ${joinList(r.items.map((item) => (item.pas_number ? `${item.name} (PAS ${item.pas_number})` : item.name)))}`,
        r.style,
        tempoText(r.tempo) && `Tempo ${tempoText(r.tempo)}`,
      ];
    case "etude":
      return [
        `${[workText(r.work), locatorText(r.locator)].filter(Boolean).join(", ")}: ${cutsText(r)}`,
        tempoText(r.tempo) && `Tempo ${tempoText(r.tempo)}`,
        r.roadmap && `Roadmap: ${r.roadmap}`,
      ];
    case "solo":
      if (r.mode === "assigned") return [`Solo: ${workText(r.work)}`];
      if (r.mode === "from_list") return [`A solo from ${r.list?.name ?? "the published list"}`];
      return ["A solo of the student's choice"];
    case "ensemble_excerpt":
      return [
        `${capitalize(r.literature)} excerpt: ${[workText(r.work), r.part && `${r.part} part`, locatorText(r.locator)]
          .filter(Boolean)
          .join(", ")}: ${cutsText(r)}`,
        tempoText(r.tempo) && `Tempo ${tempoText(r.tempo)}`,
      ];
    case "vocal_excerpt":
      return [
        `${workText(r.work)}${r.language ? ` (in ${r.language})` : ""}: ${cutsText(r)}`,
        r.part_keys &&
          `Keys: ${r.part_keys.map((pk) => `${pk.voice_parts.map(context.voicePartName).join("/")} in ${pk.key}`).join("; ")}`,
      ];
    case "vocal_range":
      return [
        `Demonstrate your range from ${r.low} to ${r.high}${
          r.demonstrated_by === "student_choice_vocalise" ? " using a warm-up of your choice" : " using the published pattern"
        }`,
        r.purpose === "placement" ? "Used to place you in a voice part" : r.purpose === "screening" ? "Used as a screening step" : "",
      ];
    case "sight_reading": {
      const details = [
        r.length_measures && plural(r.length_measures, "measure"),
        r.study_seconds !== undefined && `${r.study_seconds} seconds to study it first`,
        r.keys && `in ${joinList(r.keys, "or")}`,
        r.meters && `in ${joinList(r.meters, "or")} time`,
        r.pitch_reference && `${r.pitch_reference} pitch`,
      ].filter(Boolean);
      return [`Sight-reading${details.length ? `: ${details.join(", ")}` : ""}`, r.criteria];
    }
    case "improvisation":
      return [
        `Improvise${r.form ? ` over ${r.form}` : ""}${r.choruses ? `, ${r.choruses} chorus${r.choruses === 1 ? "" : "es"}` : ""}`,
        r.within && `Played within "${context.requirementTitle(r.within)}"`,
      ];
    case "style_demonstration":
      return [
        `Demonstrate these styles: ${joinList(r.styles)}${r.duration_measures ? `, ${r.duration_measures} measures each` : ""}`,
        tempoText(r.tempo) && `Tempo ${tempoText(r.tempo)}`,
      ];
    case "other":
      return [r.description];
    default:
      return [r.title];
  }
}

// context: { instrumentName(id), voicePartName(id), requirementTitle(id), stageName(id) }
export function requirementDisplay(requirement, context) {
  const r = requirement;
  const parts = [
    ...mainText(r, context),
    performText(r.perform),
    r.performed_with === "backing_track" && r.backing_track?.policy === "required" ? "" : PERFORMED_WITH[r.performed_with],
    policyText("Backing track", r.backing_track),
    policyText("Click track", r.click_track),
    policyText("Accompaniment", r.accompaniment),
    r.applies_to && `For ${joinList(r.applies_to.map(context.instrumentName))} only`,
    r.stage && `At the ${context.stageName(r.stage)} stage`,
    r.weight_percent !== undefined && `Worth ${r.weight_percent}% of the score`,
  ];
  const text = parts.filter(Boolean).map(sentence).join(" ");
  return text.length > 1000 ? `${text.slice(0, 997)}...` : text;
}
