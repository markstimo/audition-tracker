#!/usr/bin/env node
// Validates GitHub issue forms against the SchemaStore schemas and requires
// `render` on every textarea so dropped files are not attached.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import Ajv from "ajv";
import { parse } from "yaml";
import { REPO_ROOT } from "./lib/config.mjs";

const FORM_DIR = join(REPO_ROOT, ".github", "ISSUE_TEMPLATE");

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

function textareaProblems(form, file) {
  const problems = [];
  for (const [index, item] of (form.body ?? []).entries()) {
    if (item?.type === "textarea" && !item.attributes?.render) {
      problems.push(`${file}: body[${index}] textarea "${item.attributes?.label ?? item.id ?? index}" needs attributes.render`);
    }
  }
  return problems;
}

async function main() {
  const problems = [];
  const ajv = new Ajv({ strict: false, allErrors: true });
  const validateForm = ajv.compile(await readJson(join(REPO_ROOT, "scripts", "vendor", "github-issue-forms.json")));
  const validateConfig = ajv.compile(await readJson(join(REPO_ROOT, "scripts", "vendor", "github-issue-config.json")));

  const names = (await readdir(FORM_DIR)).sort();
  if (!names.includes("config.yml")) problems.push(".github/ISSUE_TEMPLATE/config.yml: missing");

  for (const name of names) {
    const file = `.github/ISSUE_TEMPLATE/${name}`;
    const data = parse(await readFile(join(FORM_DIR, name), "utf8"));
    if (name === "config.yml") {
      if (!validateConfig(data)) {
        for (const error of validateConfig.errors ?? []) {
          problems.push(`${file}: ${error.instancePath || "/"} ${error.message}`);
        }
      }
      continue;
    }
    if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
    if (!validateForm(data)) {
      for (const error of validateForm.errors ?? []) {
        problems.push(`${file}: ${error.instancePath || "/"} ${error.message}`);
      }
    }
    problems.push(...textareaProblems(data, file));
  }

  if (problems.length) {
    for (const problem of problems) console.error(problem);
    console.error(`${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log("issue forms compiled, 0 problems");
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
