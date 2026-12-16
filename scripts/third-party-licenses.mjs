import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const lockContent = readFileSync("package-lock.json", "utf8");
const lock = JSON.parse(lockContent);
const entries = Object.entries(lock.packages)
  .filter(([location]) => location)
  .sort(([left], [right]) => left.localeCompare(right, "en"))
  .map(([location, metadata]) => ({
    location,
    name: metadata.name || location.split("node_modules/").at(-1),
    version: metadata.version,
    license: metadata.license || "MISSING",
    scope: metadata.dev ? "development" : "runtime / peer",
    optional: metadata.optional ? "yes" : "no",
  }));
const counts = new Map();
for (const entry of entries) {
  assert.notEqual(entry.license, "MISSING", `Missing license metadata: ${entry.location}`);
  counts.set(entry.license, (counts.get(entry.license) || 0) + 1);
}
const cell = value => String(value).replaceAll("|", "\\|").replaceAll("\n", " ");
const lines = [
  "# Third-party dependency license inventory",
  "",
  "Generated from package-lock.json with `npm run licenses:generate`.",
  "This inventory records upstream package metadata; it does not relicense dependencies.",
  "Optional packages for all supported platforms are included, even when not installed locally.",
  "The development/runtime label follows the lockfile and is not a reachability assessment.",
  "Upstream license files, notices and applicable source obligations remain authoritative.",
  "This repository does not distribute node_modules or compiled third-party binaries.",
  "Review dependency notices and source availability again before distributing a container or binary.",
  "",
  `Lockfile SHA-256: \`${createHash("sha256").update(lockContent).digest("hex")}\``,
  "",
  `Package locations: ${entries.length}; missing license identifiers: 0.`,
  "",
  "| License expression | Locations |",
  "| --- | ---: |",
  ...[...counts.entries()].sort(([left], [right]) => left.localeCompare(right, "en"))
    .map(([license, count]) => `| ${cell(license)} | ${count} |`),
  "",
  "| Package | Version | License expression | Scope | Optional | Lockfile location |",
  "| --- | --- | --- | --- | --- | --- |",
  ...entries.map(entry => `| ${[entry.name, entry.version, entry.license, entry.scope, entry.optional, entry.location].map(cell).join(" | ")} |`),
  "",
];
const output = lines.join("\n");
if (process.argv.includes("--check")) {
  assert.equal(readFileSync("THIRD_PARTY_LICENSES.md", "utf8"), output, "Run npm run licenses:generate and review the changed inventory");
} else {
  writeFileSync("THIRD_PARTY_LICENSES.md", output);
}
console.log(JSON.stringify({ packages: entries.length, missingLicenses: 0, check: process.argv.includes("--check") }));
