#!/usr/bin/env node
// Compiles validated YAML packets into the static API under dist/ or --out.
// Usage: node scripts/build.mjs [--out=<dir>] [--include-fixtures] [--generated-at=<ISO>] [--commit=<sha>] [--last-source-check=<ISO>]
import { join, resolve } from "node:path";
import { REPO_ROOT } from "./lib/config.mjs";
import { checkApiOutput, checkIndexHashes, checkNoFixtures, checkPublishedSchema } from "./lib/build-checks.mjs";
import { compileApi, validateRoots, writeBuild } from "./lib/compile.mjs";
import { headCommit, headCommitTime } from "./lib/git.mjs";
import { generatePublishedSchema, serialize } from "./build-schemas.mjs";
import { loadApiSchemas, loadPublishedSchema, PUBLISHED_SCHEMA_PATH } from "./lib/schemas.mjs";

const USAGE =
  "usage: node scripts/build.mjs [--out=<dir>] [--include-fixtures] [--generated-at=<ISO>] [--commit=<sha>] [--last-source-check=<ISO>]";

const DATE_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$/;
const COMMIT = /^[a-f0-9]{7,40}$/;

function takeValue(argv, index, flag) {
  const arg = argv[index];
  if (arg.startsWith(`${flag}=`)) return { value: arg.slice(flag.length + 1), next: index };
  if (arg === flag) {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    return { value, next: index + 1 };
  }
  return null;
}

function parseArgs(argv) {
  const options = {
    out: join(REPO_ROOT, "dist"),
    includeFixtures: false,
    generatedAt: undefined,
    commit: undefined,
    lastSourceCheck: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--include-fixtures") options.includeFixtures = true;
    else if (arg === "--out" || arg.startsWith("--out=")) {
      const taken = takeValue(argv, i, "--out");
      options.out = resolve(taken.value);
      i = taken.next;
    } else if (arg === "--generated-at" || arg.startsWith("--generated-at=")) {
      const taken = takeValue(argv, i, "--generated-at");
      options.generatedAt = taken.value;
      i = taken.next;
      if (!DATE_TIME.test(options.generatedAt) || Number.isNaN(new Date(options.generatedAt).getTime())) {
        throw new Error(`invalid --generated-at value "${options.generatedAt}"`);
      }
    } else if (arg === "--commit" || arg.startsWith("--commit=")) {
      const taken = takeValue(argv, i, "--commit");
      options.commit = taken.value;
      i = taken.next;
      if (!COMMIT.test(options.commit)) throw new Error(`invalid --commit value "${options.commit}"`);
    } else if (arg === "--last-source-check" || arg.startsWith("--last-source-check=")) {
      const taken = takeValue(argv, i, "--last-source-check");
      const value = taken.value;
      i = taken.next;
      if (value === "" || value === "null") options.lastSourceCheck = null;
      else if (!DATE_TIME.test(value) || Number.isNaN(new Date(value).getTime())) {
        throw new Error(`invalid --last-source-check value "${value}"`);
      } else options.lastSourceCheck = value;
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option "${arg}"`);
    } else {
      throw new Error(`unexpected argument "${arg}"`);
    }
  }
  return options;
}

function printIssues(issues) {
  for (const issue of issues) {
    const where = issue.path ? ` ${issue.path}` : "";
    console.error(`${issue.file ?? ""}${where}: ${issue.code} ${issue.message}`.trim());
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

  let generatedAt = options.generatedAt;
  let commit = options.commit;
  try {
    generatedAt ??= headCommitTime();
    commit ??= headCommit();
  } catch (error) {
    console.error(`could not read git HEAD: ${error.message}`);
    process.exit(2);
  }

  const roots = [join(REPO_ROOT, "data")];
  if (options.includeFixtures) roots.push(join(REPO_ROOT, "fixtures", "valid"));

  const { issues } = await validateRoots(roots);
  const errors = issues.filter((issue) => issue.level === "error");
  if (errors.length) {
    printIssues(errors);
    console.error(`${errors.length} error${errors.length === 1 ? "" : "s"}; build aborted`);
    process.exit(1);
  }

  const compiled = await compileApi({
    roots,
    generatedAt,
    commit,
    lastSourceCheck: options.lastSourceCheck,
  });
  const written = await writeBuild(options.out, compiled);

  const apiSchemas = await loadApiSchemas();
  const published = await loadPublishedSchema();
  const documents = {
    "api/v1/index.json": compiled.index,
  };
  const schemas = {
    "api/v1/index.json": apiSchemas.index,
  };
  for (const [bundleUrl, { bundle }] of Object.entries(compiled.bundles)) {
    documents[`api/v1/${bundleUrl}`] = bundle;
    schemas[`api/v1/${bundleUrl}`] = apiSchemas.bundle;
    for (const packet of bundle.packets) {
      documents[packet.id] = packet;
      schemas[packet.id] = published;
    }
  }

  const bundleTexts = Object.fromEntries(
    Object.entries(compiled.bundles).map(([url, { text }]) => [url, text]),
  );
  const buildIssues = [
    ...checkApiOutput(documents, schemas),
    ...checkIndexHashes(compiled.index, bundleTexts),
    ...(options.includeFixtures ? [] : checkNoFixtures(compiled.index)),
    ...(await checkPublishedSchema(PUBLISHED_SCHEMA_PATH, serialize(await generatePublishedSchema()))),
  ];
  if (buildIssues.length) {
    printIssues(buildIssues);
    process.exit(1);
  }

  const fileCount = Object.keys(written).length;
  console.log(`wrote ${fileCount} files to ${options.out}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
