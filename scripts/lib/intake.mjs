// Shared intake for GitHub issue forms, the no-account web form, and the
// project mailbox. Contact details, mentions, and attachments never belong
// in a rendered issue.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { REPO_ROOT } from "./config.mjs";

export const FORM_PATH = join(REPO_ROOT, ".github", "ISSUE_TEMPLATE", "submit-audition-update.yml");
export const LABELS_PATH = join(REPO_ROOT, ".github", "labels.yml");

export const BASE_LABELS = ["audition-update", "needs-triage"];
export const VIA_LABELS = {
  "web-form": "via-web-form",
  email: "via-email",
  "github-form": null,
};

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const MAILTO = /mailto:[^\s>)]+/gi;
const PHONE = /(?:\+?1[\s.-]?)?(?:\([0-9]{3}\)|[0-9]{3})[\s.-][0-9]{3}[\s.-][0-9]{4}\b/g;
const MENTION = /(^|[^A-Za-z0-9._%+-])@[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?/g;
const MD_IMAGE = /!\[[^\]]*]\([^)]+\)/g;
const MD_LINK = /\[([^\]]*)]\(([^)]+)\)/g;
const HTML_MEDIA = /<\/?(?:img|attachment|video|audio)\b[^>]*>/gi;
const ATTACHMENT_URL =
  /https?:\/\/(?:(?:private-)?user-images\.githubusercontent\.com|github\.com\/(?:user-attachments\/(?:assets|files)|[^/\s]+\/[^/\s]+\/files)|(?:drive|docs)\.google\.com\/(?:file|open|uc|document|spreadsheets|presentation)\/)[^\s)>\]]+/gi;
const FILE_URL = /https?:\/\/[^\s)>\]]+\.(?:pdf|png|jpe?g|gif|webp|svg|zip|docx?|musicxml|mxl|mp3|mp4|mov|wav)(?:\?[^\s)>\]]*)?/gi;
const BARE_ATTACHMENT_HOST = /(?:private-)?user-images\.githubusercontent\.com\/[^\s)>\]]+|github\.com\/user-attachments\/[^\s)>\]]+/gi;

const CONTACT_KEYS = new Set([
  "email",
  "e-mail",
  "email address",
  "email-address",
  "contact",
  "contact email",
  "contact-email",
  "contact phone",
  "contact-phone",
  "phone",
  "phone number",
  "phone-number",
  "telephone",
  "mobile",
  "name",
  "your name",
  "full name",
  "from",
  "reply-to",
  "reply to",
  "cc",
  "bcc",
  "sender",
]);

const ATTACHMENT_KEYS = new Set([
  "attachment",
  "attachments",
  "file",
  "files",
  "upload",
  "uploads",
  "photo",
  "photos",
  "image",
  "images",
  "pdf",
]);

const EMPTY_MARKERS = new Set(["", "_no response_", "none", "n/a", "na", "-"]);

let formCache;
let labelsCache;

export async function loadForm() {
  if (!formCache) {
    formCache = parse(await readFile(FORM_PATH, "utf8"));
  }
  return formCache;
}

export async function loadRepoLabels() {
  if (!labelsCache) {
    labelsCache = parse(await readFile(LABELS_PATH, "utf8"));
  }
  return labelsCache;
}

export function formFields(form) {
  return (form.body ?? []).filter((item) => item?.type && item.type !== "markdown" && item.id);
}

function normalizeKey(key) {
  return String(key ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_:]+/g, " ")
    .replace(/\s+/g, " ");
}

function aliasMap(form) {
  const map = new Map();
  for (const field of formFields(form)) {
    map.set(normalizeKey(field.id), field.id);
    map.set(normalizeKey(field.attributes?.label), field.id);
  }
  map.set("school year", "school-year");
  map.set("instrument", "instrument");
  map.set("voice part", "instrument");
  map.set("update kind", "update-kind");
  map.set("what kind of update", "update-kind");
  map.set("source link", "source-link");
  map.set("official source", "source-link");
  map.set("document version", "document-version");
  map.set("what changed", "what-changed");
  map.set("your role", "role");
  return map;
}

function isDroppedKey(key) {
  const normalized = normalizeKey(key);
  return CONTACT_KEYS.has(normalized) || ATTACHMENT_KEYS.has(normalized);
}

function matches(regex, text) {
  regex.lastIndex = 0;
  const found = regex.test(text);
  regex.lastIndex = 0;
  return found;
}

export function isAttachmentUrl(url) {
  const value = String(url ?? "").trim();
  if (!value) return false;
  if (matches(ATTACHMENT_URL, value) || matches(BARE_ATTACHMENT_HOST, value)) return true;
  if (/^https?:\/\//i.test(value) && matches(FILE_URL, value) && !isOfficialPdfLink(value)) return true;
  return false;
}

function isOfficialPdfLink(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && /\.pdf$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function stripUrlUserinfo(text) {
  return text.replace(/https?:\/\/[^/\s]*@/gi, (match) => match.replace(/\/\/[^/]*@/, "//"));
}

export function sanitizeText(value, { keepOfficialPdf = false } = {}) {
  if (value == null) return "";
  let text = String(value);
  text = text.replace(MD_IMAGE, " ");
  text = text.replace(HTML_MEDIA, " ");
  text = text.replace(MD_LINK, (full, label, href) => {
    if (isAttachmentUrl(href) || /^mailto:/i.test(href)) return " ";
    if (!keepOfficialPdf && isOfficialPdfLink(href) && /\.(?:png|jpe?g|gif|webp|svg)$/i.test(href)) return " ";
    return label || href;
  });
  text = text.replace(ATTACHMENT_URL, " ");
  text = text.replace(BARE_ATTACHMENT_HOST, " ");
  text = text.replace(FILE_URL, (url) => (keepOfficialPdf && isOfficialPdfLink(url) ? url : " "));
  text = text.replace(MAILTO, " ");
  text = stripUrlUserinfo(text);
  text = text.replace(EMAIL, " ");
  text = text.replace(PHONE, " ");
  text = text.replace(MENTION, "$1");
  text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ");
  return text.trim();
}

function firstValue(value) {
  if (Array.isArray(value)) {
    if (value.length === 1) return firstValue(value[0]);
    return value.map((item) => firstValue(item)).filter((item) => item !== "" && item != null);
  }
  if (value && typeof value === "object") {
    if ("value" in value) return firstValue(value.value);
    if ("answer" in value) return firstValue(value.answer);
  }
  return value;
}

function asList(value) {
  const flat = firstValue(value);
  if (flat == null || flat === "") return [];
  if (Array.isArray(flat)) return flat.flatMap((item) => asList(item));
  return String(flat)
    .split(/\s*,\s*|\n+/)
    .map((item) => item.replace(/^- \[[ xX]\]\s*/, "").trim())
    .filter(Boolean);
}

function asText(value) {
  const flat = firstValue(value);
  if (flat == null) return "";
  if (Array.isArray(flat)) return flat.map((item) => asText(item)).filter(Boolean).join(", ");
  return String(flat).trim();
}

function isEmptyMarker(value) {
  return EMPTY_MARKERS.has(String(value ?? "").trim().toLowerCase());
}

function unwrapFence(text) {
  const trimmed = String(text ?? "").trim();
  const match = trimmed.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
  return match ? match[1] : trimmed;
}

function parseConfirmations(value, options) {
  const labels = options.map((option) => option.label);
  if (value == null || value === "") return [];
  if (Array.isArray(value) || (typeof value === "object" && value)) {
    const selected = asList(value).map((item) => item.replace(/^- \[[ xX]\]\s*/, "").trim());
    return labels.filter((label) => selected.some((item) => item.toLowerCase() === label.toLowerCase() || item === "true"));
  }
  const text = String(value);
  const checked = [];
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const box = new RegExp(`- \\[([xX ])\\]\\s*${escaped}`);
    const match = text.match(box);
    if (match) {
      if (match[1].toLowerCase() === "x") checked.push(label);
      continue;
    }
    if (text.toLowerCase().includes(label.toLowerCase())) checked.push(label);
  }
  return checked;
}

function emptyAnswers(form) {
  const answers = {};
  for (const field of formFields(form)) {
    if (field.type === "dropdown" && field.attributes?.multiple) answers[field.id] = [];
    else if (field.type === "checkboxes") answers[field.id] = [];
    else answers[field.id] = "";
  }
  return answers;
}

function assignField(answers, field, raw) {
  if (field.type === "dropdown" && field.attributes?.multiple) {
    answers[field.id] = asList(raw).map((item) => sanitizeText(item)).filter((item) => !isEmptyMarker(item));
    return;
  }
  if (field.type === "checkboxes") {
    answers[field.id] = parseConfirmations(raw, field.attributes?.options ?? []);
    return;
  }
  const text = unwrapFence(asText(raw));
  if (isEmptyMarker(text)) {
    answers[field.id] = "";
    return;
  }
  const keepOfficialPdf = field.id === "source-link";
  answers[field.id] = sanitizeText(text, { keepOfficialPdf });
}

function collectRawEntries(input) {
  if (input == null) return [];
  if (typeof input === "string") return [];
  if (Array.isArray(input)) {
    return input.flatMap((item) => {
      if (item && typeof item === "object") {
        const key = item.id ?? item.title ?? item.label ?? item.question ?? item.name;
        const value = item.value ?? item.answer ?? item.response ?? item;
        return key ? [[key, value]] : [];
      }
      return [];
    });
  }
  if (typeof input !== "object") return [];
  if (input.answers && typeof input.answers === "object") return collectRawEntries(input.answers);
  if (input.namedValues && typeof input.namedValues === "object") return collectRawEntries(input.namedValues);
  if (input.body && typeof input.body === "string" && !input.state && !input.State) return [];
  return Object.entries(input);
}

export function detectVia(input, fallback = "github-form") {
  if (input && typeof input === "object") {
    const via = input.via ?? input.channel ?? input.source;
    if (via === "web-form" || via === "via-web-form" || via === "google-form") return "web-form";
    if (via === "email" || via === "via-email" || via === "mailbox") return "email";
    if (via === "github-form" || via === "github") return "github-form";
  }
  return fallback;
}

function parseJsonInput(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function parseGithubBody(text, form) {
  const answers = emptyAnswers(form);
  const fields = formFields(form);
  const byLabel = new Map(fields.map((field) => [field.attributes.label, field]));
  const heading = /^### (.+)$/gm;
  const matches = [...text.matchAll(heading)];
  if (!matches.length) return null;
  for (let i = 0; i < matches.length; i += 1) {
    const label = matches[i][1].trim();
    const field = byLabel.get(label);
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const raw = text.slice(start, end).trim();
    if (field) assignField(answers, field, raw);
  }
  return answers;
}

function parseKeyedText(text, form) {
  const answers = emptyAnswers(form);
  const aliases = aliasMap(form);
  const fields = new Map(formFields(form).map((field) => [field.id, field]));
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let current = null;
  let buffer = [];

  const flush = () => {
    if (!current) return;
    const field = fields.get(current);
    if (field) assignField(answers, field, buffer.join("\n").trim());
    current = null;
    buffer = [];
  };

  for (const line of lines) {
    const keyed = line.match(/^([^:]{1,80}):\s*(.*)$/);
    if (keyed) {
      const key = keyed[1].trim();
      if (isDroppedKey(key)) {
        flush();
        current = null;
        continue;
      }
      const id = aliases.get(normalizeKey(key));
      if (id) {
        flush();
        current = id;
        buffer = keyed[2] ? [keyed[2]] : [];
        continue;
      }
    }
    if (current) buffer.push(line);
  }
  flush();
  return answers;
}

function answersFromObject(object, form) {
  const answers = emptyAnswers(form);
  const aliases = aliasMap(form);
  const fields = new Map(formFields(form).map((field) => [field.id, field]));
  for (const [key, value] of collectRawEntries(object)) {
    if (isDroppedKey(key)) continue;
    if (["via", "channel", "source", "title", "labels", "body"].includes(normalizeKey(key).replace(/ /g, "-"))) continue;
    const id = aliases.get(normalizeKey(key));
    if (!id) continue;
    assignField(answers, fields.get(id), value);
  }
  return answers;
}

export async function parseSubmission(input, options = {}) {
  const form = options.form ?? (await loadForm());
  let via = options.via;
  let answers;

  if (typeof input === "string") {
    const json = parseJsonInput(input);
    if (json) {
      via = via ?? detectVia(json, "web-form");
      if (json.body && typeof json.body === "string" && !json.answers && !json.state && !json.State) {
        answers = parseGithubBody(json.body, form) ?? parseKeyedText(json.body, form);
      } else {
        answers = answersFromObject(json, form);
      }
    } else if (/^### /m.test(input)) {
      via = via ?? "github-form";
      answers = parseGithubBody(input, form);
    } else {
      via = via ?? "email";
      answers = parseKeyedText(input, form);
    }
  } else if (input && typeof input === "object") {
    via = via ?? detectVia(input, "web-form");
    if (typeof input.body === "string" && !input.answers && !input.state && !input.State && !input.namedValues) {
      answers = parseGithubBody(input.body, form) ?? parseKeyedText(input.body, form);
    } else {
      answers = answersFromObject(input, form);
    }
  } else {
    throw new Error("submission must be text or an object");
  }

  return { via: via ?? "github-form", answers: canonicalize(answers, form) };
}

function canonicalize(answers, form) {
  const clean = emptyAnswers(form);
  for (const field of formFields(form)) {
    assignField(clean, field, answers[field.id]);
  }
  return clean;
}

function githubValue(field, value) {
  if (field.type === "dropdown" && field.attributes?.multiple) {
    return value.length ? value.join(", ") : "_No response_";
  }
  if (field.type === "checkboxes") {
    return (field.attributes?.options ?? [])
      .map((option) => `- [${value.includes(option.label) ? "x" : " "}] ${option.label}`)
      .join("\n");
  }
  if (field.type === "textarea") {
    if (!value) return "_No response_";
    return `\`\`\`text\n${value}\n\`\`\``;
  }
  return value || "_No response_";
}

export function renderIssueBody(answers, form) {
  const blocks = [];
  for (const field of formFields(form)) {
    blocks.push(`### ${field.attributes.label}`, "", githubValue(field, answers[field.id]), "");
  }
  return `${blocks.join("\n").trim()}\n`;
}

export function renderIssueTitle(answers, form) {
  const prefix = form.title ?? "Audition update: ";
  const bits = [answers.state, answers["school-year"], ...(answers.ensemble ?? []), answers.instrument]
    .map((item) => sanitizeText(item))
    .filter(Boolean);
  return `${prefix}${bits.join(" ")}`.trim();
}

export function labelsFor(via) {
  const extra = VIA_LABELS[via];
  return extra ? [...BASE_LABELS, extra] : [...BASE_LABELS];
}

function requiredProblems(answers, form) {
  const problems = [];
  for (const field of formFields(form)) {
    const value = answers[field.id];
    if (field.validations?.required) {
      const empty = Array.isArray(value) ? value.length === 0 : !value;
      if (empty) problems.push(`${field.attributes.label} is required`);
    }
    if (field.type === "checkboxes") {
      for (const option of field.attributes?.options ?? []) {
        if (option.required && !value.includes(option.label)) {
          problems.push(`confirmation required: ${option.label}`);
        }
      }
    }
  }
  return problems;
}

export function assertCleanIssue(text) {
  const problems = [];
  const sample = String(text ?? "");
  if (matches(EMAIL, sample) || matches(MAILTO, sample)) problems.push("contact email");
  if (matches(PHONE, sample)) problems.push("phone number");
  if (matches(MENTION, sample)) problems.push("mention");
  if (
    matches(MD_IMAGE, sample) ||
    matches(HTML_MEDIA, sample) ||
    matches(ATTACHMENT_URL, sample) ||
    matches(BARE_ATTACHMENT_HOST, sample)
  ) {
    problems.push("attachment");
  }
  return problems;
}

export async function renderIssue(input, options = {}) {
  const form = options.form ?? (await loadForm());
  const parsed = await parseSubmission(input, options);
  const via = options.via ?? parsed.via ?? "web-form";
  const answers = canonicalize(parsed.answers, form);
  const problems = requiredProblems(answers, form);
  if (problems.length) {
    const error = new Error(problems.join("; "));
    error.problems = problems;
    throw error;
  }
  const title = renderIssueTitle(answers, form);
  const body = renderIssueBody(answers, form);
  const labels = labelsFor(via);
  const leaks = [...assertCleanIssue(title), ...assertCleanIssue(body)];
  if (leaks.length) {
    throw new Error(`rendered issue still contains ${[...new Set(leaks)].join(", ")}`);
  }
  return { title, body, labels, via, answers };
}

export function publicAnswers(answers) {
  return structuredClone(answers);
}
