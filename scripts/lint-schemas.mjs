#!/usr/bin/env node
// Compiles every schema with Ajv in strict mode and enforces the construction
// rules in plan section 3.4. Exit 0 when clean, 1 on problems, 2 on crash.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  API_SCHEMA_DIR,
  API_SCHEMA_NAMES,
  apiSchemaId,
  createAjv,
  loadPublishedSchema,
  publishedSchemaId,
  SOURCE_SCHEMA_DIR,
  SOURCE_SCHEMA_NAMES,
  sourceSchemaId,
} from "./lib/schemas.mjs";

function findFormatsWithoutPattern(node, path, problems) {
  if (Array.isArray(node)) {
    node.forEach((item, i) => findFormatsWithoutPattern(item, `${path}/${i}`, problems));
  } else if (node !== null && typeof node === "object") {
    if (typeof node.format === "string" && typeof node.pattern !== "string") {
      problems.push(`${path}: "format" without a paired "pattern"`);
    }
    for (const [key, value] of Object.entries(node)) findFormatsWithoutPattern(value, `${path}/${key}`, problems);
  }
}

async function main() {
  const problems = [];
  const sources = {};

  for (const name of SOURCE_SCHEMA_NAMES) {
    const file = `schemas/source/${name}.schema.json`;
    const schema = JSON.parse(await readFile(join(SOURCE_SCHEMA_DIR, `${name}.schema.json`), "utf8"));
    if ("$id" in schema) problems.push(`${file}: must not declare $id; it is derived from SCHEMA_BASE_URL`);
    findFormatsWithoutPattern(schema, file, problems);
    sources[name] = { ...schema, $id: sourceSchemaId(name) };
  }

  const ajv = createAjv();
  try {
    for (const schema of Object.values(sources)) ajv.addSchema(schema);
    for (const name of SOURCE_SCHEMA_NAMES) ajv.getSchema(sourceSchemaId(name));
  } catch (error) {
    problems.push(`source schemas: ${error.message}`);
  }

  const published = await loadPublishedSchema().catch(() => null);
  const file = "schemas/audition-packet.schema.json";
  if (!published) {
    problems.push(`${file}: missing; run npm run build:schemas`);
  } else {
    if (published.$id !== publishedSchemaId()) problems.push(`${file}: $id is not ${publishedSchemaId()}`);
    findFormatsWithoutPattern(published, file, problems);
    try {
      createAjv().compile(published);
    } catch (error) {
      problems.push(`${file}: ${error.message}`);
    }
  }

  for (const name of API_SCHEMA_NAMES) {
    const file = `schemas/api/v1/${name}.schema.json`;
    const schema = JSON.parse(await readFile(join(API_SCHEMA_DIR, `${name}.schema.json`), "utf8"));
    if ("$id" in schema) problems.push(`${file}: must not declare $id; it is derived from SCHEMA_BASE_URL`);
    findFormatsWithoutPattern(schema, file, problems);
    try {
      createAjv().compile({ $id: apiSchemaId(name), ...schema });
    } catch (error) {
      problems.push(`${file}: ${error.message}`);
    }
  }

  if (problems.length) {
    for (const problem of problems) console.error(problem);
    console.error(`${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log(`${SOURCE_SCHEMA_NAMES.length + 1 + API_SCHEMA_NAMES.length} schemas compiled in strict mode, 0 problems`);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
