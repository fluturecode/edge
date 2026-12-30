// Imports the built package by name, through its "exports" map.
// Run with: npm run test:package (builds first).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

for (const [specifier, names] of [
  ['@edge-protocol/sdk', ['EdgePass', 'PolicyEngine', 'ExecutionEngine', 'createWithFireblocks', 'MIST_PER_SUI', 'isV2', 'EDGE_ERROR_CODES']],
  ['@edge-protocol/sdk/react', ['useEdgePass', 'useBudgetStatus', 'useSimulate']],
]) {
  const esm = await import(specifier);
  const cjs = require(specifier);
  for (const name of names) {
    assert.ok(esm[name] !== undefined, `ESM ${specifier} is missing ${name}`);
    assert.equal(esm[name], cjs[name], `${specifier} ${name} differs between ESM and CommonJS`);
  }
  console.log(`  ✓ ${specifier}: ESM and CommonJS expose ${names.length} checked exports`);
}
