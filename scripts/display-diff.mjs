#!/usr/bin/env node
// Writes a plain-English display diff of packets changed since a git ref.
// Usage: node scripts/display-diff.mjs --changed-since=<ref>
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { REPO_ROOT } from "./lib/config.mjs";
import { listFiles, refExists, showFile } from "./lib/git.mjs";
import { validateTarget } from "./lib/rules.mjs";

function parseArgs(argv) {
  const flag = argv.find((arg) => arg.startsWith("--changed-since="));
  if (!flag) throw new Error("usage: node scripts/display-diff.mjs --changed-since=<ref>");
  const ref = flag.slice("--changed-since=".length);
  if (!ref) throw new Error("--changed-since needs a ref");
  return ref;
}

async function packetsFromRoot(root) {
  const result = await validateTarget(root);
  return new Map(result.packets.map(({ packet }) => [packet.id, packet]));
}

async function packetsFromRef(ref) {
  const dir = await mkdtemp(join(tmpdir(), "audition-display-"));
  try {
    for (const path of listFiles(ref, "data")) {
      const text = showFile(ref, path);
      if (text == null) continue;
      const dest = join(dir, path.slice("data/".length));
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, text);
    }
    return await packetsFromRoot(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function requirementMap(packet) {
  return new Map((packet?.requirements ?? []).map((requirement) => [requirement.id, requirement.display]));
}

function renderPacketDiff(id, before, after) {
  const lines = [`### ${id}`];
  if (!before) lines.push("", "Added packet.");
  if (!after) {
    lines.push("", "Packet is missing from the working tree.");
    return lines.join("\n");
  }
  const beforeReqs = requirementMap(before);
  const afterReqs = requirementMap(after);
  const ids = [...new Set([...beforeReqs.keys(), ...afterReqs.keys()])].sort();
  let changed = !before;
  for (const reqId of ids) {
    const oldText = beforeReqs.get(reqId);
    const newText = afterReqs.get(reqId);
    if (oldText === newText) continue;
    changed = true;
    lines.push("", `- ${reqId}`);
    if (oldText) lines.push(`  - before: ${oldText}`);
    if (newText) lines.push(`  - after: ${newText}`);
    else lines.push("  - removed");
  }
  if (!changed) lines.push("", "No display text changed.");
  return lines.join("\n");
}

async function main() {
  let ref;
  try {
    ref = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  if (!refExists(ref)) {
    console.error(`no such ref: ${ref}`);
    process.exit(2);
  }

  const before = await packetsFromRef(ref);
  const after = await packetsFromRoot(join(REPO_ROOT, "data"));
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
  const changed = ids.filter((id) => JSON.stringify(requirementMap(before.get(id))) !== JSON.stringify(requirementMap(after.get(id))));

  console.log("## Packet display diff");
  if (!changed.length) {
    console.log("");
    console.log("No packet display text changed.");
    return;
  }
  for (const id of changed) {
    console.log("");
    console.log(renderPacketDiff(id, before.get(id), after.get(id)));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
