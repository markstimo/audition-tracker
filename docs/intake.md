# No-account intake

Directors can already open the GitHub issue form. A no-account web form and a project mailbox are planned so a report can become the same kind of issue without a GitHub account.

The live form URL and mailbox address are **not published**. They do not exist yet. Do not invent placeholder links. [docs/for-directors.md](for-directors.md) stays the public guide until those addresses are real.

## What the repository holds now

- The GitHub issue form: `.github/ISSUE_TEMPLATE/submit-audition-update.yml`
- Labels `via-web-form` and `via-email` in `.github/labels.yml`
- `node scripts/parse-issue.mjs` reads a GitHub issue body, web-form JSON, or mailbox text
- `node scripts/render-issue.mjs` writes the issue title, body, and labels

A web-form answer and the same GitHub form answer parse to the same fields. Rendered issues use the GitHub form headings so later triage does not depend on which channel the report used.

## Privacy

The rendered issue never includes:

- Contact details such as email addresses or phone numbers
- `@` mentions
- File attachments, image embeds, or upload URLs

The web form and mailbox may collect a reply address so a maintainer can ask a follow-up. That address stays in the form host or the mailbox. It is not copied into GitHub.

Do not attach PDFs or photos of music on any channel. An official public PDF may be cited as a source URL.

## Labels

Every audition update uses `audition-update` and `needs-triage`.

| Channel | Extra label |
| --- | --- |
| GitHub issue form | none |
| No-account web form | `via-web-form` |
| Project mailbox | `via-email` |

## Local commands

```text
node scripts/parse-issue.mjs path/to/submission.txt
node scripts/render-issue.mjs --via=web-form path/to/answers.json
node scripts/render-issue.mjs --via=email path/to/message.txt
```

`--format=issue` prints the title and body. The default JSON is what a later GitHub App would post.

## Live setup, not done in this repository

Creating the live channels needs accounts this repository cannot provide:

1. A Google account that can own the form and its Apps Script project
2. A project mailbox that can receive director mail
3. A GitHub App installed on this repository with **Issues: write** only

Until those exist, keep the public docs free of form and mailbox links. After they exist, publish the real URLs in `docs/for-directors.md` and `.github/ISSUE_TEMPLATE/config.yml`.

The later hook should parse the submission, render the issue, and open it with the labels above. Schema `$id` values, the organisation, and the domain stay unchanged until a separate decision.
