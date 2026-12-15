#!/usr/bin/env node
// benchmark.ts - Times the dictionary code a hover and a page scan actually run

import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { initDictionaries, lookupWordAt, segmentRun } from '../src/dictionary/dictionary.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, __dirname.includes('dist') ? '../../..' : '../..');

// Fail CI if p99 exceeds these (catches algorithmic regressions)
const LOOKUP_P99_LIMIT_MS = 10;
const SEGMENT_P99_LIMIT_MS = 20;

/** The characters the content script segments per request (`SLICE_CHARS`). */
const SLICE_CHARS = 2000;

/**
 * The dictionary loads its data with `fetch(chrome.runtime.getURL(...))` in
 * the offscreen document; here both read the generated files from disk, so the
 * code timed is the extension's own.
 */
function stubExtensionFetch(): void {
  Object.assign(globalThis, {
    chrome: { runtime: { getURL: (path: string) => path } },
    fetch: async (path: string) => {
      const file = join(rootDir, 'public', path);
      if (!existsSync(file)) {
        throw new Error(`Dictionary not found: ${file}. Run pnpm build:dict first.`);
      }
      const text = readFileSync(file, 'utf-8');
      return { json: async () => JSON.parse(text) as unknown };
    },
  });
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)] ?? 0;
}

/** Runs hovered part way into a word, the way the cursor usually lands on it. */
const HOVERS: Array<[run: string, offset: number]> = [
  ['你好嗎', 0], ['我們學習中文', 3], ['今天天氣很好', 1], ['中華人民共和國', 2],
  ['電話號碼是多少', 3], ['普通話和廣東話', 5], ['我去圖書館看書', 3], ['香港大學', 1],
  ['佢哋喺度食緊飯', 2], ['唔該晒你', 1], ['工作朋友', 2], ['的', 0],
  ['我想去图书馆看书', 4], ['这个问题很难', 3], ['谢谢你的帮助', 1],
];

const PARAGRAPH =
  '今天天氣很好，我們一起去公園散步。他說明天會下雨，所以要帶雨傘。' +
  '我想去圖書館看書，然後回家做功課。這個問題很難，但是我會努力解決。' +
  '你吃飯了嗎？我們去餐廳吧，佢哋喺度等緊我哋。香港大學的學生正在學習普通話和廣東話。';

const SLICE = PARAGRAPH.repeat(Math.ceil(SLICE_CHARS / PARAGRAPH.length)).slice(0, SLICE_CHARS);

interface BenchResult {
  label: string;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
}

function bench(label: string, iterations: number, run: () => void): BenchResult {
  run();
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    run();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return {
    label,
    mean: times.reduce((a, b) => a + b, 0) / times.length,
    p50: percentile(times, 50),
    p95: percentile(times, 95),
    p99: percentile(times, 99),
  };
}

function ms(n: number): string {
  return `${n.toFixed(3)}ms`;
}

function report(r: BenchResult): void {
  console.log(`  ${r.label}: mean=${ms(r.mean)}  p50=${ms(r.p50)}  p95=${ms(r.p95)}  p99=${ms(r.p99)}`);
}

async function main(): Promise<void> {
  console.log('[Bench] Loading dictionaries...');
  stubExtensionFetch();
  await initDictionaries();

  console.log(`[Bench] lookupWordAt, ${HOVERS.length} hovers x 1000`);
  const lookups = HOVERS.map(([run, offset]) =>
    bench(`"${run}"@${offset}`, 1000, () => lookupWordAt(run, offset)));
  lookups.forEach(report);

  console.log(`\n[Bench] segmentRun, ${SLICE.length} characters x 100`);
  const segment = bench('slice', 100, () => segmentRun(SLICE));
  report(segment);

  const worstLookup = lookups.reduce((a, b) => (a.p99 > b.p99 ? a : b));
  console.log(`\n[Bench] Summary:`);
  console.log(`  Lookup max p99: ${ms(worstLookup.p99)} (${worstLookup.label}), limit ${LOOKUP_P99_LIMIT_MS}ms`);
  console.log(`  Segment p99: ${ms(segment.p99)}, limit ${SEGMENT_P99_LIMIT_MS}ms`);

  const failures = [
    worstLookup.p99 > LOOKUP_P99_LIMIT_MS && `lookup p99 ${ms(worstLookup.p99)} for ${worstLookup.label}`,
    segment.p99 > SEGMENT_P99_LIMIT_MS && `segment p99 ${ms(segment.p99)}`,
  ].filter(Boolean);
  if (failures.length > 0) {
    console.error(`\n[Bench] FAIL: ${failures.join('; ')}`);
    process.exit(1);
  }

  console.log(`\n[Bench] OK: All within threshold.`);
}

void main();
