import { readFile } from "node:fs/promises";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { REPO_ROOT, SCHEMA_BASE_URL, SCHEMA_VERSION } from "./config.mjs";

export const SOURCE_SCHEMA_NAMES = ["defs", "vocab", "region", "ensemble", "candidate", "packet"];

export const SOURCE_SCHEMA_DIR = join(REPO_ROOT, "schemas", "source");
export const PUBLISHED_SCHEMA_PATH = join(REPO_ROOT, "schemas", "audition-packet.schema.json");
export const API_SCHEMA_DIR = join(REPO_ROOT, "schemas", "api", "v1");
export const API_SCHEMA_NAMES = ["index", "bundle"];

export function sourceSchemaId(name) {
  return new URL(`schemas/source/${name}.schema.json`, SCHEMA_BASE_URL).href;
}

export function publishedSchemaId(version = SCHEMA_VERSION) {
  return new URL(`schemas/v${version}/audition-packet.schema.json`, SCHEMA_BASE_URL).href;
}

export function apiSchemaId(name) {
  return new URL(`schemas/api/v1/${name}.schema.json`, SCHEMA_BASE_URL).href;
}

export function createAjv() {
  // strictRequired cannot see properties declared on a parent schema from
  // inside anyOf/then branches, so it rejects valid conditional requirements.
  const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true, verbose: true });
  addFormats(ajv);
  return ajv;
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

// Source schemas carry no `$id` on disk; it is derived from SCHEMA_BASE_URL here
// so that changing the base is a one-line edit.
export async function loadSourceSchemas() {
  const schemas = {};
  for (const name of SOURCE_SCHEMA_NAMES) {
    const schema = await readJson(join(SOURCE_SCHEMA_DIR, `${name}.schema.json`));
    schemas[name] = { $id: sourceSchemaId(name), ...schema };
  }
  return schemas;
}

export async function loadPublishedSchema() {
  return readJson(PUBLISHED_SCHEMA_PATH);
}

export async function loadApiSchemas() {
  const schemas = {};
  for (const name of API_SCHEMA_NAMES) {
    const schema = await readJson(join(API_SCHEMA_DIR, `${name}.schema.json`));
    schemas[name] = { $id: apiSchemaId(name), ...schema };
  }
  return schemas;
}

export async function closedValidators() {
  const ajv = createAjv();
  const schemas = await loadSourceSchemas();
  for (const schema of Object.values(schemas)) ajv.addSchema(schema);
  const validators = {};
  for (const name of SOURCE_SCHEMA_NAMES) {
    if (name !== "defs") validators[name] = ajv.getSchema(sourceSchemaId(name));
  }
  validators.vocabFile = (kind) => ajv.getSchema(`${sourceSchemaId("vocab")}#/$defs/${kind}File`);
  return validators;
}

export async function openValidator() {
  return createAjv().compile(await loadPublishedSchema());
}
