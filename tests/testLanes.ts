import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifySpecialistLane,
  type SpecialistLane,
} from '../server/lib/intentRouter.ts';

interface LaneTestCase {
  id: string;
  expected: SpecialistLane;
  hasImage?: boolean;
  selectedCore?: string;
  note?: string;
  prompt: string;
}

const ALL_LANES: readonly SpecialistLane[] = [
  'cod',
  'nex',
  'explorer',
  'wellness',
  'casual',
];

function truncate(text: string, maxLen: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function pad(value: string, width: number): string {
  if (value.length >= width) {
    return value.slice(0, width);
  }
  return value + ' '.repeat(width - value.length);
}

function main(): void {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const casesPath = resolve(currentDir, 'lanes.json');
  const raw = readFileSync(casesPath, 'utf8');
  const cases = JSON.parse(raw) as LaneTestCase[];

  const results = cases.map((tc, index) => {
    const classification = classifySpecialistLane(
      tc.prompt,
      tc.hasImage ?? false,
      tc.selectedCore ?? 'auto'
    );
    const passed = classification.lane === tc.expected;
    return {
      num: index + 1,
      tc,
      actual: classification.lane,
      label: classification.label,
      passed,
    };
  });

  const cols = {
    num: 3,
    id: 7,
    status: 6,
    expected: 9,
    actual: 9,
    prompt: 56,
  };

  const divider = [
    '-'.repeat(cols.num),
    '-'.repeat(cols.id),
    '-'.repeat(cols.status),
    '-'.repeat(cols.expected),
    '-'.repeat(cols.actual),
    '-'.repeat(cols.prompt),
  ].join('-+-');

  const header = [
    pad('#', cols.num),
    pad('ID', cols.id),
    pad('STATUS', cols.status),
    pad('EXPECTED', cols.expected),
    pad('ACTUAL', cols.actual),
    pad('PROMPT', cols.prompt),
  ].join(' | ');

  console.log('\nFlux AI — Specialist Lane Classifier Test Suite (Offline, 0 AI API calls)\n');
  console.log(header);
  console.log(divider);

  for (const row of results) {
    const line = [
      pad(String(row.num), cols.num),
      pad(row.tc.id, cols.id),
      pad(row.passed ? 'PASS' : 'FAIL', cols.status),
      pad(row.tc.expected, cols.expected),
      pad(row.actual, cols.actual),
      truncate(row.tc.prompt, cols.prompt),
    ].join(' | ');
    console.log(line);
  }

  console.log(divider);

  const perLaneSummary = ALL_LANES.map((lane) => {
    const laneRows = results.filter((r) => r.tc.expected === lane);
    const lanePassed = laneRows.filter((r) => r.passed).length;
    return `${lane}: ${lanePassed}/${laneRows.length}`;
  }).join(' | ');

  const totalPassed = results.filter((r) => r.passed).length;
  const totalFailed = results.length - totalPassed;

  console.log(`\nPer-lane: ${perLaneSummary}`);
  console.log(`Total:    ${totalPassed}/${results.length} passed, ${totalFailed} failed\n`);

  if (totalFailed > 0) {
    console.log('Failed cases:');
    for (const row of results.filter((r) => !r.passed)) {
      const note = row.tc.note ? ` (${row.tc.note})` : '';
      console.log(
        `  - [${row.tc.id}]${note}: expected "${row.tc.expected}", got "${row.actual}" (${row.label})`
      );
    }
    console.log('');
    process.exitCode = 1;
  }
}

main();
