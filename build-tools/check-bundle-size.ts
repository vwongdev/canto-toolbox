#!/usr/bin/env node
// check-bundle-size.ts - Fails when the content script outgrows its budget

import { readFileSync, statSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, __dirname.includes('dist') ? '../../..' : '../..');
const distDir = join(rootDir, 'dist');

// The content script is injected into every page the reader opens, so its
// weight is paid on every load. ~103 KB at the time this budget was set.
const CONTENT_SCRIPT_BUDGET_BYTES = 120 * 1024;

interface BuiltManifest {
  content_scripts: { js: string[] }[];
  web_accessible_resources: { resources: string[] }[];
}

const manifestPath = join(distDir, 'manifest.json');
if (!existsSync(manifestPath)) {
  throw new Error(`Built manifest not found: ${manifestPath}. Run vite build first.`);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as BuiltManifest;

// crxjs injects a small loader that imports the real script and its chunks,
// listing every one of them as a web-accessible resource.
const files = new Set([
  ...manifest.content_scripts.flatMap(script => script.js),
  ...manifest.web_accessible_resources
    .flatMap(entry => entry.resources)
    .filter(resource => resource.endsWith('.js')),
]);

const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`;

let total = 0;
for (const file of [...files].sort()) {
  const size = statSync(join(distDir, file)).size;
  total += size;
  console.log(`[Size] ${file}: ${kb(size)}`);
}

console.log(`[Size] Content script total: ${kb(total)} of ${kb(CONTENT_SCRIPT_BUDGET_BYTES)}`);

if (total > CONTENT_SCRIPT_BUDGET_BYTES) {
  console.error(`[Size] FAIL: content script exceeds its budget by ${kb(total - CONTENT_SCRIPT_BUDGET_BYTES)}`);
  process.exit(1);
}
