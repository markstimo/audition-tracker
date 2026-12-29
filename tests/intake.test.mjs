import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO_ROOT } from "../scripts/lib/config.mjs";
import {
  assertCleanIssue,
  labelsFor,
  loadForm,
  loadRepoLabels,
  parseSubmission,
  renderIssue,
  sanitizeText,
} from "../scripts/lib/intake.mjs";

const GITHUB_BODY = `### State

WV

### School year

2026-2027

### Level

High school

### Ensemble

Concert Band

### Instrument or voice part

Clarinet

### What kind of update

New requirements posted

### How the official information is available

Public web page or PDF

### Official source link

https://example.org/auditions

### Date or version shown on the document or email

Rev. 15 Sept 2026

### What changed, in your own words

\`\`\`text
Clarinet etudes were posted.
\`\`\`

### Details if you have them

\`\`\`text
Rose 32 Etudes No. 3
\`\`\`

### Your role

Band director

### Confirmations

- [x] This information comes from an official source.
- [x] I am not uploading copyrighted music.
- [x] I understand a reviewer will check this before it is published.
`;

const WEB_FORM = {
  via: "web-form",
  answers: {
    State: "WV",
    "School year": "2026-2027",
    Level: "High school",
    Ensemble: ["Concert Band"],
    "Instrument or voice part": "Clarinet",
    "What kind of update": "New requirements posted",
    "How the official information is available": "Public web page or PDF",
    "Official source link": "https://example.org/auditions",
    "Date or version shown on the document or email": "Rev. 15 Sept 2026",
    "What changed, in your own words": "Clarinet etudes were posted.",
    "Details if you have them": "Rose 32 Etudes No. 3",
    "Your role": "Band director",
    Confirmations: [
      "This information comes from an official source.",
      "I am not uploading copyrighted music.",
      "I understand a reviewer will check this before it is published.",
    ],
    "Contact email": "director@school.example",
    "Phone number": "304-555-0100",
    Attachments: ["https://github.com/user-attachments/files/123/score.pdf"],
  },
};

const EMAIL_TEXT = `From: Director Name <director@school.example>
Reply-To: director@school.example

State: WV
School year: 2026-2027
Level: High school
Ensemble: Concert Band
Instrument or voice part: Clarinet
What kind of update: New requirements posted
How the official information is available: Public web page or PDF
Official source link: https://example.org/auditions
Date or version shown on the document or email: Rev. 15 Sept 2026
What changed, in your own words:
Clarinet etudes were posted. Ask @maintainer or call 304-555-0100.
Details if you have them:
Rose 32 Etudes No. 3
See ![scan](https://user-images.githubusercontent.com/1/scan.png)
Your role: Band director
Confirmations:
This information comes from an official source.
I am not uploading copyrighted music.
I understand a reviewer will check this before it is published.
`;

describe("intake parsing", () => {
  test("a web-form answer and the same GitHub form answer parse identically", async () => {
    const fromGithub = await parseSubmission(GITHUB_BODY);
    const fromWeb = await parseSubmission(WEB_FORM);
    assert.deepEqual(fromWeb.answers, fromGithub.answers);
    assert.equal(fromGithub.via, "github-form");
    assert.equal(fromWeb.via, "web-form");
  });

  test("mailbox text parses to the same public fields after sanitizing", async () => {
    const fromGithub = await parseSubmission(GITHUB_BODY);
    const fromEmail = await parseSubmission(EMAIL_TEXT);
    assert.equal(fromEmail.via, "email");
    assert.equal(fromEmail.answers.state, fromGithub.answers.state);
    assert.equal(fromEmail.answers["what-changed"].includes("Clarinet etudes were posted."), true);
    assert.equal(fromEmail.answers["what-changed"].includes("@"), false);
    assert.equal(fromEmail.answers["what-changed"].includes("304-555-0100"), false);
    assert.equal(fromEmail.answers.details.includes("user-images.githubusercontent.com"), false);
    assert.equal(JSON.stringify(fromEmail).includes("director@school.example"), false);
  });

  test("the closed form-verification issue body still parses", async () => {
    const body = `### State

Other

### School year

2026-2027

### Level

High school

### Ensemble

Other

### Instrument or voice part

All

### What kind of update

I checked this and it is correct

### How the official information is available

Public web page or PDF

### Official source link

https://github.com/markstimo/audition-tracker

### Date or version shown on the document or email

_No response_

### What changed, in your own words

\`\`\`text
Form verification only. No official audition change.
\`\`\`

### Details if you have them

\`\`\`text
No book, etude, measures, or tempo. Attachment check already done.
\`\`\`

### Your role

None

### Confirmations

- [x] This information comes from an official source.
- [x] I am not uploading copyrighted music.
- [x] I understand a reviewer will check this before it is published.
`;
    const parsed = await parseSubmission(body);
    assert.equal(parsed.answers.state, "Other");
    assert.equal(parsed.answers["document-version"], "");
    assert.equal(parsed.answers.role, "");
    assert.equal(parsed.answers.confirmations.length, 3);
  });
});

describe("intake rendering", () => {
  test("rendered issues match GitHub form headings and omit private data", async () => {
    const rendered = await renderIssue({
      ...WEB_FORM,
      answers: {
        ...WEB_FORM.answers,
        "What changed, in your own words":
          "Clarinet etudes were posted. Email director@school.example or ping @someone. ![pdf](https://github.com/user-attachments/files/9/list.pdf)",
      },
    });
    assert.equal(rendered.title.startsWith("Audition update: "), true);
    assert.deepEqual(rendered.labels, ["audition-update", "needs-triage", "via-web-form"]);
    assert.match(rendered.body, /^### State$/m);
    assert.match(rendered.body, /```text\nClarinet etudes were posted/);
    assert.deepEqual(assertCleanIssue(rendered.title), []);
    assert.deepEqual(assertCleanIssue(rendered.body), []);
    assert.equal(rendered.body.includes("director@school.example"), false);
    assert.equal(rendered.body.includes("304-555-0100"), false);
    assert.equal(rendered.body.includes("@someone"), false);
    assert.equal(rendered.body.includes("user-attachments"), false);
    const roundTrip = await parseSubmission(rendered.body);
    const original = await parseSubmission(GITHUB_BODY);
    assert.equal(roundTrip.answers.state, original.answers.state);
    assert.equal(roundTrip.answers["what-changed"].includes("director@"), false);
  });

  test("email renders with via-email and keeps an official PDF source URL", async () => {
    const rendered = await renderIssue(
      EMAIL_TEXT.replace("https://example.org/auditions", "https://example.org/packet.pdf"),
      { via: "email" },
    );
    assert.deepEqual(rendered.labels, labelsFor("email"));
    assert.equal(rendered.answers["source-link"], "https://example.org/packet.pdf");
    assert.equal(rendered.body.includes("director@school.example"), false);
    assert.deepEqual(assertCleanIssue(rendered.body), []);
  });

  test("render fails when a required confirmation is missing", async () => {
    await assert.rejects(
      () =>
        renderIssue({
          via: "web-form",
          answers: { ...WEB_FORM.answers, Confirmations: ["This information comes from an official source."] },
        }),
      /confirmation required/,
    );
  });
});

describe("intake sanitizer", () => {
  test("sanitizeText drops contacts, mentions, and attachments", () => {
    const clean = sanitizeText(
      "Write director@school.example or 304-555-0100, ping @octocat, see ![x](https://user-images.githubusercontent.com/1/a.png)",
    );
    assert.equal(clean.includes("director@school.example"), false);
    assert.equal(clean.includes("304-555-0100"), false);
    assert.equal(clean.includes("@octocat"), false);
    assert.equal(clean.includes("user-images.githubusercontent.com"), false);
  });
});

describe("intake labels and docs", () => {
  test("repo labels include via-web-form and via-email", async () => {
    const labels = await loadRepoLabels();
    const names = labels.map((label) => label.name);
    assert.equal(names.includes("via-web-form"), true);
    assert.equal(names.includes("via-email"), true);
    assert.equal(names.includes("audition-update"), true);
    assert.equal(names.includes("needs-triage"), true);
  });

  test("public docs do not publish live form or mailbox links", async () => {
    const directors = await readFile(join(REPO_ROOT, "docs", "for-directors.md"), "utf8");
    const intake = await readFile(join(REPO_ROOT, "docs", "intake.md"), "utf8");
    const config = await readFile(join(REPO_ROOT, ".github", "ISSUE_TEMPLATE", "config.yml"), "utf8");
    for (const text of [directors, intake, config]) {
      assert.equal(/https?:\/\/(?:docs\.google\.com\/forms|forms\.gle)\//i.test(text), false);
      assert.equal(/mailto:/i.test(text), false);
    }
    assert.match(directors, /not published until they exist|not live yet|do not exist yet/i);
    assert.match(intake, /not published/i);
  });

  test("the issue form field labels stay aligned with the renderer", async () => {
    const form = await loadForm();
    const rendered = await renderIssue(GITHUB_BODY, { via: "github-form" });
    for (const item of form.body) {
      if (item.type === "markdown") continue;
      assert.match(rendered.body, new RegExp(`^### ${item.attributes.label}$`, "m"));
    }
  });
});

describe("intake commands", () => {
  test("parse-issue and render-issue run on a GitHub body", () => {
    const parsed = spawnSync(process.execPath, ["scripts/parse-issue.mjs"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      input: GITHUB_BODY,
    });
    assert.equal(parsed.status, 0, parsed.stderr);
    const payload = JSON.parse(parsed.stdout);
    assert.equal(payload.answers.state, "WV");

    const rendered = spawnSync(process.execPath, ["scripts/render-issue.mjs", "--via=web-form"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      input: JSON.stringify(WEB_FORM),
    });
    assert.equal(rendered.status, 0, rendered.stderr);
    const issue = JSON.parse(rendered.stdout);
    assert.deepEqual(issue.labels, ["audition-update", "needs-triage", "via-web-form"]);
    assert.equal(issue.body.includes("director@school.example"), false);
  });
});
