#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

interface GltfValidationIssues {
  readonly numErrors: number;
  readonly numWarnings: number;
  readonly numInfos: number;
  readonly numHints: number;
}

interface GltfValidationReport {
  readonly issues?: GltfValidationIssues;
}

interface GltfValidatorModule {
  validateBytes(
    bytes: Uint8Array,
    options: { readonly uri: string; readonly maxIssues: number },
  ): Promise<GltfValidationReport>;
}

function isGltfValidatorModule(candidate: unknown): candidate is GltfValidatorModule {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'validateBytes' in candidate &&
    typeof candidate.validateBytes === 'function'
  );
}

const [validatorRoot, inputPath] = process.argv.slice(2);
if (!validatorRoot || !inputPath) {
  throw new Error(
    'usage: node tools/asset-pipeline/tree_family_gltf_validate.ts VALIDATOR_ROOT INPUT.glb',
  );
}

const validatorUrl = pathToFileURL(join(resolve(validatorRoot), 'module.mjs')).href;
const loadedModule: unknown = await import(validatorUrl);
if (!isGltfValidatorModule(loadedModule)) {
  throw new Error(`Invalid Khronos validator module at ${validatorUrl}`);
}

const bytes = new Uint8Array(await readFile(inputPath));
const report = await loadedModule.validateBytes(bytes, {
  uri: basename(inputPath),
  maxIssues: 64,
});
const issues = report.issues;
if (!issues || issues.numErrors !== 0 || issues.numWarnings !== 0) {
  throw new Error(
    `Khronos validation failed: errors=${issues?.numErrors ?? 'missing'} warnings=${issues?.numWarnings ?? 'missing'}`,
  );
}
process.stdout.write(
  `PASS: Khronos GLB validation errors=0 warnings=0 infos=${issues.numInfos} hints=${issues.numHints}\n`,
);
