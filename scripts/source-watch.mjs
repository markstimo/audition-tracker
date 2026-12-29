#!/usr/bin/env node
// Re-fetches public allowlisted source URLs already stored under data/,
// compares hashes, and opens or updates one issue per region.
// Does not rewrite packets and does not publish the API.
// Usage: node scripts/source-watch.mjs [--data=<dir>] [--now=<ISO>] [--update-issues] [--json]
import { join, resolve } from "node:path";
import { REPO_ROOT } from "./lib/config.mjs";
import { runSourceWatch, syncRegionIssues } from "./lib/source-watch.mjs";

const USAGE = "usage: node scripts/source-watch.mjs [--data=<dir>] [--now=<ISO>] [--update-issues] [--json]";

function parseArgs(argv) {
  const options = {
    dataRoot: join(REPO_ROOT, "data"),
    now: new Date(),
    updateIssues: false,
    json: false,
  };
  for (const arg of argv) {
    if (arg === "--update-issues") options.updateIssues = true;
    else if (arg === "--json") options.json = true;
    else if (arg.startsWith("--data=")) options.dataRoot = resolve(arg.slice("--data=".length));
    else if (arg.startsWith("--now=")) {
      const now = new Date(arg.slice("--now=".length));
      if (Number.isNaN(now.getTime())) throw new Error(`invalid --now value "${arg.slice("--now=".length)}"`);
      options.now = now;
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option "${arg}"`);
    } else {
      throw new Error(`unexpected argument "${arg}"`);
    }
  }
  return options;
}

function printReport(result) {
  for (const report of result.reports) {
    const dead = report.findings.dead.length;
    const changed = report.findings.changed.length;
    const stale = report.findings.stale.length;
    const deadlines = report.findings.deadlines.length;
    console.log(
      `${report.country}/${report.region}: ${report.results.length} sources, ${dead} dead, ${changed} changed, ${stale} stale, ${deadlines} upcoming deadlines`,
    );
  }
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    process.exit(2);
  }

  const result = await runSourceWatch({ dataRoot: options.dataRoot, now: options.now });
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else printReport(result);

  if (!options.updateIssues) return;

  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!repo || !token) {
    console.error("--update-issues needs GITHUB_REPOSITORY and GITHUB_TOKEN");
    process.exit(2);
  }
  const actions = await syncRegionIssues(result.reports, { repo, token });
  for (const action of actions) {
    console.log(`${action.action} #${action.number} ${action.title}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
