#!/usr/bin/env node
// Parse a GitHub issue body, web-form JSON, or mailbox text into the same
// audition-update answers. Contact fields are dropped.
// Usage: node scripts/parse-issue.mjs [--via=github-form|web-form|email] [file|-]
import { readFile } from "node:fs/promises";
import { parseSubmission } from "./lib/intake.mjs";

const USAGE = "usage: node scripts/parse-issue.mjs [--via=github-form|web-form|email] [file|-]";

function parseArgs(argv) {
  const options = { via: undefined, path: "-" };
  for (const arg of argv) {
    if (arg.startsWith("--via=")) {
      options.via = arg.slice("--via=".length);
      if (!["github-form", "web-form", "email"].includes(options.via)) {
        throw new Error(`unknown --via value "${options.via}"`);
      }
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
  const parsed = await parseSubmission(text, { via: options.via });
  console.log(JSON.stringify(parsed, null, 2));
}

main().catch((error) => {
  console.error(error.message || error);
  console.error(USAGE);
  process.exit(error.problems ? 1 : 2);
});
