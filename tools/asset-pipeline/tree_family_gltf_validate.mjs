#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [validatorRoot, inputPath] = process.argv.slice(2);
if (!validatorRoot || !inputPath) {
  throw new Error(
    "usage: node tools/tree_family_gltf_validate.mjs VALIDATOR_ROOT INPUT.glb",
  );
}

const validatorUrl = pathToFileURL(
  join(resolve(validatorRoot), "module.mjs"),
).href;
const validator = await import(validatorUrl);
const bytes = new Uint8Array(await readFile(inputPath));
const report = await validator.validateBytes(bytes, {
  uri: basename(inputPath),
  maxIssues: 64,
});
const issues = report.issues;
if (!issues || issues.numErrors !== 0 || issues.numWarnings !== 0) {
  throw new Error(
    `Khronos validation failed: errors=${issues?.numErrors ?? "missing"} ` +
      `warnings=${issues?.numWarnings ?? "missing"}`,
  );
}
console.log(
  `PASS: Khronos GLB validation errors=0 warnings=0 infos=${issues.numInfos} hints=${issues.numHints}`,
);
