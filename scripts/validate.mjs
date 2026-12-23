#!/usr/bin/env node
// Validates audition data. Exit 0 with no errors, 1 with errors, 2 on a usage
// or internal failure.
// Usage: node scripts/validate.mjs [paths...] [--strict] [--now=<ISO>] [--changed-since=<ref>] [--format=text|github|json]
import { existsSync } from "node:fs";
import { refExists } from "./lib/git.mjs";
import { validateTarget } from "./lib/rules.mjs";

const USAGE =
  "usage: node scripts/validate.mjs [paths...] [--strict] [--now=<ISO>] [--changed-since=<ref>] [--format=text|github|json]";

function parseArgs(argv) {
  const options = { paths: [], format: "text", strict: false, now: undefined, changedSince: undefined };
  for (const arg of argv) {
    if (arg === "--strict") options.strict = true;
    else if (arg.startsWith("--format=")) {
      options.format = arg.slice("--format=".length);
      if (!["text", "github", "json"].includes(options.format)) throw new Error(`unknown format "${options.format}"`);
    } else if (arg.startsWith("--now=")) {
      const value = arg.slice("--now=".length);
      const now = new Date(value);
      if (Number.isNaN(now.getTime())) throw new Error(`invalid --now value "${value}"`);
      options.now = now;
    } else if (arg.startsWith("--changed-since=")) {
      options.changedSince = arg.slice("--changed-since=".length);
      if (!options.changedSince) throw new Error("--changed-since needs a ref");
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option "${arg}"`);
    } else {
      options.paths.push(arg);
    }
  }
  if (!options.paths.length) options.paths.push("data");
  return options;
}

function escapeGithub(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function print(issues, format) {
  const errors = issues.filter((i) => i.level === "error").length;
  const warnings = issues.length - errors;
  if (format === "json") {
    const clean = issues.map(({ abs, ...issue }) => issue);
    console.log(JSON.stringify({ errors, warnings, issues: clean }, null, 2));
    return errors;
  }
  for (const issue of issues) {
    const where = issue.path ? ` ${issue.path}` : "";
    if (format === "github") {
      console.log(`::${issue.level === "error" ? "error" : "warning"} file=${issue.file},title=${issue.code}::${escapeGithub(`${issue.path} ${issue.message}`.trim())}`);
    } else {
      console.log(`${issue.file}${where}: ${issue.code} ${issue.message}`);
    }
  }
  console.log(`${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}`);
  return errors;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    process.exit(2);
  }
  if (options.changedSince && !refExists(options.changedSince)) {
    console.error(`no such ref: ${options.changedSince}`);
    process.exit(2);
  }
  const missing = options.paths.filter((path) => !existsSync(path));
  if (missing.length) {
    console.error(`no such path: ${missing.join(", ")}`);
    process.exit(2);
  }

  const seen = new Set();
  const issues = [];
  for (const path of options.paths) {
    for (const issue of (await validateTarget(path, options)).issues) {
      const key = `${issue.file}|${issue.path}|${issue.code}|${issue.message}`;
      if (!seen.has(key)) {
        seen.add(key);
        issues.push(issue);
      }
    }
  }
  process.exitCode = print(issues, options.format) > 0 ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
