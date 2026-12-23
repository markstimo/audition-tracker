import { test } from "node:test";
import assert from "node:assert/strict";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "yaml";

test("Ajv compiles a Draft 2020-12 schema and enforces formats", () => {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  const validate = ajv.compile({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: { date: { type: "string", format: "date" } },
    required: ["date"],
  });
  assert.equal(validate({ date: "2026-12-23" }), true);
  assert.equal(validate({ date: "2026-13-01" }), false);
});

test("YAML 1.2 core schema keeps dates and NO as strings", () => {
  const doc = parse("date: 2026-12-23\nstate: NO\n");
  assert.equal(doc.date, "2026-12-23");
  assert.equal(doc.state, "NO");
});
