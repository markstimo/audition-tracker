#!/usr/bin/env node
// Render a GitHub issue from a parsed submission, web-form JSON, or mailbox
// text. Contact details, mentions, and attachments are stripped.
// Usage: node scripts/render-issue.mjs [--via=github-form|web-form|email] [--format=json|issue] [file|-]
import { readFile } from "node:fs/promises";
import { renderIssue } from "./lib/intake.mjs";

const USAGE =
  "usage: node scripts/render-issue.mjs [--via=github-form|web-form|email] [--format=json|issue] [file|-]";

function parseArgs(argv) {
  const options = { via: undefined, format: "json", path: "-" };
  for (const arg of argv) {
    if (arg.startsWith("--via=")) {
      options.via = arg.slice("--via=".length);
      if (!["github-form", "web-form", "email"].includes(options.via)) {
        throw new Error(`unknown --via value "${options.via}"`);
      }
    } else if (arg.startsWith("--format=")) {
      options.format = arg.slice("--format=".length);
      if (!["json", "issue"].includes(options.format)) throw new Error(`unknown format "${options.format}"`);
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option "${arg}"`);
    } else {
      options.path = arg;
    }
  }
  return options;
}

async function readInput(path) {
  if (!path || path === "-") {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
  }
  return readFile(path, "utf8");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const text = await readInput(options.path);
  const rendered = await renderIssue(text, { via: options.via });
  if (options.format === "issue") {
    console.log(rendered.title);
    console.log("");
    console.log(rendered.body.trimEnd());
    return;
  }
  console.log(JSON.stringify({
    title: rendered.title,
    body: rendered.body,
    labels: rendered.labels,
    via: rendered.via,
  }, null, 2));
}

main().catch((error) => {
  console.error(error.message || error);
  if (!error.problems) console.error(USAGE);
  process.exit(error.problems ? 1 : 2);
});
