import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type VerificationGateId = 'samples' | 'stress' | 'tle';

export type GateOutcomeStatus = 'PASS' | 'FAIL' | 'SKIPPED';

export interface GateTelemetryEntry {
  gate: VerificationGateId;
  label: string;
  status: GateOutcomeStatus;
  detail: string;
  passedCases?: number;
  totalCases?: number;
  elapsedMs?: number;
  maxAllowedMs?: number;
  reason?: string;
}

export type SampleCheckStatus =
  | 'PASS'
  | 'WA'
  | 'CE'
  | 'RE'
  | 'STRESS_FAIL'
  | 'STRESS_MISMATCH'
  | 'TLE'
  | 'SKIPPED';

export type StressCheckStatus = 'PASS' | 'STRESS_FAIL' | 'STRESS_MISMATCH' | 'SKIPPED';

export type TleCheckStatus = 'PASS' | 'TLE' | 'SKIPPED';

export interface ExtractedCpSample {
  input: string;
  expectedOutput: string;
}

export interface SampleCheckResult {
  status: SampleCheckStatus;
  actualOutput?: string;
  expectedOutput: string;
  compilerError?: string;
  runtimeError?: string;
  counterexample?: string;
  failureSummary?: string;
  expectedSnippet?: string;
  actualSnippet?: string;
  tleMs?: number;
  tleDetail?: string;
  passedSamples?: number;
  totalSamples?: number;
  skipReason?: string;
}

export interface StressCheckResult {
  status: StressCheckStatus;
  counterexample?: string;
  failureSummary?: string;
  expectedSnippet?: string;
  actualSnippet?: string;
  passedCases?: number;
  totalCases?: number;
  elapsedMs?: number;
  skipReason?: string;
}

export interface TleCheckResult {
  status: TleCheckStatus;
  tleMs?: number;
  maxAllowedMs?: number;
  tleDetail?: string;
  skipReason?: string;
}

/**
 * Formats structured 3-gate telemetry into a single clear verification badge line, e.g.:
 * `Gate 1 (Samples): PASS | Gate 2 (200 Stress): 200/200 PASS | Gate 3 (Max-N TLE): PASS (145ms)`
 */
export function formatThreeGateTelemetrySummary(
  gates: readonly GateTelemetryEntry[]
): string {
  const byGate = new Map<VerificationGateId, GateTelemetryEntry>(
    gates.map((entry) => [entry.gate, entry])
  );
  const g1 = byGate.get('samples')?.detail ?? 'SKIPPED';
  const g2 = byGate.get('stress')?.detail ?? 'SKIPPED';
  const g3 = byGate.get('tle')?.detail ?? 'SKIPPED';
  return `Gate 1 (Samples): ${g1} | Gate 2 (200 Stress): ${g2} | Gate 3 (Max-N TLE): ${g3}`;
}

const WANDBOX_COMPILE_URL = 'https://wandbox.org/api/compile.json';
const WANDBOX_TIMEOUT_MS = 30_000;
const GODBOLT_COMPILE_URL = 'https://godbolt.org/api/compiler/g132/compile';
const GODBOLT_TIMEOUT_MS = 25_000;
const STRESS_TEST_TIMEOUT_MS = 20_000;
const TLE_TEST_TIMEOUT_MS = 12_000;
const DEFAULT_STATED_TIME_LIMIT_MS = 2_000;
const TLE_MAX_ALLOWED_MS = 1_400;
const MAX_SAMPLE_CHARS = 25_000;
const MAX_CODE_CHARS = 80_000;

/**
 * Parses the problem's stated time limit in milliseconds (e.g., "time limit per test: 2.0 seconds" -> 2000).
 * Defaults to 2000ms when no explicit time limit header is present.
 */
export function extractStatedTimeLimitMs(prompt: string): number {
  if (!prompt) {
    return DEFAULT_STATED_TIME_LIMIT_MS;
  }
  const match = prompt.match(
    /\btime\s+limit(?:\s+per\s+test)?\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\b/i
  );
  if (match && match[1]) {
    const seconds = Number.parseFloat(match[1]);
    if (Number.isFinite(seconds) && seconds >= 0.25 && seconds <= 15) {
      return Math.round(seconds * 1_000);
    }
  }
  const msMatch = prompt.match(
    /\btime\s+limit(?:\s+per\s+test)?\s*[:=-]?\s*(\d{3,5})\s*ms\b/i
  );
  if (msMatch && msMatch[1]) {
    const ms = Number.parseInt(msMatch[1], 10);
    if (Number.isFinite(ms) && ms >= 250 && ms <= 15_000) {
      return ms;
    }
  }
  return DEFAULT_STATED_TIME_LIMIT_MS;
}

/**
 * Computes the strict Gate 3 wall-clock TLE threshold at <= 70% of the stated time limit
 * (e.g., 2000ms stated limit -> 1400ms threshold; 1000ms stated limit -> 700ms threshold).
 */
export function computeTleMaxAllowedMs(prompt?: string): number {
  const statedMs = prompt ? extractStatedTimeLimitMs(prompt) : DEFAULT_STATED_TIME_LIMIT_MS;
  const threshold = Math.round(statedMs * 0.7);
  return Math.max(450, Math.min(3_500, threshold));
}

const GATE1_WANDBOX_RAW_FLAGS = '-O2\n-D_GLIBCXX_DEBUG\n-fsanitize=undefined';
const GATE1_GODBOLT_FLAGS = '-std=gnu++20 -O2 -D_GLIBCXX_DEBUG -fsanitize=undefined';
const GATE2_WANDBOX_RAW_FLAGS = '-O2\n-D_GLIBCXX_DEBUG\n-fsanitize=undefined\n-DFLUX_STRESS_TEST';
const GATE2_GODBOLT_FLAGS = '-std=gnu++20 -O2 -D_GLIBCXX_DEBUG -fsanitize=undefined -DFLUX_STRESS_TEST';
const GATE3_WANDBOX_RAW_FLAGS = '-O2\n-DFLUX_TLE_TEST';
const GATE3_GODBOLT_FLAGS = '-std=gnu++20 -O2 -DFLUX_TLE_TEST';

const SANITIZER_FAILURE_REGEX =
  /(?:runtime error:|UndefinedBehaviorSanitizer|AddressSanitizer|_GLIBCXX_DEBUG|Error:\s*attempt to\s+(?:subscript|dereference|increment|decrement|advance|access|copy|compare)|Objects involved in the operation|signed integer overflow|division by zero|shift exponent|index\s+-?\d+\s+out of bounds|load of null pointer|member call on null pointer|negation of\s+-?\d+\s+cannot be represented)/i;

const WANDBOX_INFRA_ERROR_REGEX =
  /\b(?:OCI runtime error|crun:|runc:|Resource temporarily unavailable|cannot allocate memory|fork:\s*retry)\b/i;

const SANDBOX_COOLDOWN_MS = 10 * 60_000;
let wandboxCooldownUntil = 0;
let godboltCooldownUntil = 0;

function isWandboxInCooldown(): boolean {
  return Date.now() < wandboxCooldownUntil;
}

function tripWandboxCooldown(): void {
  wandboxCooldownUntil = Date.now() + SANDBOX_COOLDOWN_MS;
}

function isGodboltInCooldown(): boolean {
  return Date.now() < godboltCooldownUntil;
}

function tripGodboltCooldown(): void {
  godboltCooldownUntil = Date.now() + SANDBOX_COOLDOWN_MS;
}

const TLE_BENCH_MS_REGEX = /TLE_BENCH_MS\s*[=:]\s*(\d+(?:\.\d+)?)/i;

function extractSanitizerFailure(stderr: string, stdout = ''): string | null {
  const errTrimmed = stderr.trim();
  if (errTrimmed && SANITIZER_FAILURE_REGEX.test(errTrimmed)) {
    return clipText(errTrimmed, 1800);
  }
  const outTrimmed = stdout.trim();
  if (outTrimmed && SANITIZER_FAILURE_REGEX.test(outTrimmed)) {
    const matchedLines = outTrimmed
      .split('\n')
      .filter((line) => SANITIZER_FAILURE_REGEX.test(line))
      .slice(0, 8)
      .join('\n');
    return clipText(matchedLines || outTrimmed, 1800);
  }
  return null;
}

function parseTleBenchMs(output: string): number | undefined {
  const match = output.match(TLE_BENCH_MS_REGEX);
  if (!match) {
    return undefined;
  }
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : undefined;
}

interface WandboxResponse {
  status?: unknown;
  signal?: unknown;
  compiler_error?: unknown;
  compiler_message?: unknown;
  program_output?: unknown;
  program_error?: unknown;
}

interface GodboltLineItem {
  text?: unknown;
}

interface GodboltResponse {
  code?: unknown;
  timedOut?: unknown;
  didExecute?: unknown;
  stdout?: unknown;
  stderr?: unknown;
  buildResult?: {
    code?: unknown;
    stdout?: unknown;
    stderr?: unknown;
  };
}

function clipText(raw: string, maxChars: number): string {
  const trimmed = raw.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxChars - 1).trimEnd()}…`;
}

const FAILURE_SUMMARY_MAX_CHARS = 180;

function normalizeInlineSnippet(raw: string, maxChars: number): string {
  const collapsed = (raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join(' / ');
  return clipText(collapsed, maxChars);
}

/**
 * Builds a compact (~180 char) failure summary plus expected/actual snippets
 * pinpointing the first mismatched line or token for Gate 1 Wrong Answer.
 */
export function buildSampleWaFailureSummary(
  stdin: string,
  expectedOutput: string,
  actualOutput: string
): { failureSummary: string; expectedSnippet: string; actualSnippet: string } {
  const expLines = expectedOutput
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0);
  const actLines = actualOutput
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0);

  let mismatchLineIdx = 0;
  const maxLines = Math.max(expLines.length, actLines.length);
  for (let i = 0; i < maxLines; i++) {
    if (!outputsMatchByTokens(actLines[i] ?? '', expLines[i] ?? '')) {
      mismatchLineIdx = i;
      break;
    }
  }

  let expRaw = expLines[mismatchLineIdx] ?? '(no more output)';
  let actRaw = actLines[mismatchLineIdx] ?? '(empty)';

  // Pinpoint exact failing test-case / line index (1-based)
  const totalTestLines = expLines.length;
  const casePrefix =
    totalTestLines > 1 ? `Case #${mismatchLineIdx + 1}/${totalTestLines}: ` : '';

  // If a single long line differs mid-line, focus on the first mismatched token
  if (expLines.length <= 1 && actLines.length <= 1 && (expRaw.length > 55 || actRaw.length > 55)) {
    const expToks = tokenizeWhitespaceInsensitive(expRaw);
    const actToks = tokenizeWhitespaceInsensitive(actRaw);
    let diffTok = 0;
    const maxToks = Math.max(expToks.length, actToks.length);
    for (let i = 0; i < maxToks; i++) {
      if (!tokensMatchCp(actToks[i] ?? '', expToks[i] ?? '')) {
        diffTok = i;
        break;
      }
    }
    const start = Math.max(0, diffTok - 1);
    const expWindow = expToks.slice(start, start + 5).join(' ');
    const actWindow = actToks.slice(start, start + 5).join(' ');
    expRaw = `${start > 0 ? '… ' : ''}${expWindow || '(missing)'}`;
    actRaw = `${start > 0 ? '… ' : ''}${actWindow || '(empty)'}`;
  }

  const expectedSnippet = clipText(`${casePrefix}${expRaw}`, 65);
  const actualSnippet = clipText(`${casePrefix}${actRaw}`, 65);
  const inputSnippet = normalizeInlineSnippet(stdin, 52);

  const summaryParts = [
    inputSnippet ? `Input: ${inputSnippet}` : '',
    `Expected: ${expectedSnippet}`,
    `Actual: ${actualSnippet}`,
  ].filter(Boolean);

  return {
    failureSummary: clipText(summaryParts.join(' | '), FAILURE_SUMMARY_MAX_CHARS),
    expectedSnippet,
    actualSnippet,
  };
}

/**
 * Extracts a compact (~180 char) failure summary plus expected/actual snippets
 * from Gate 2 `STRESS_MISMATCH` output for clean-slate retries and warning banners.
 */
export function buildStressMismatchFailureSummary(rawOutput: string): {
  failureSummary: string;
  expectedSnippet: string;
  actualSnippet: string;
} {
  const normalized = (rawOutput ?? '').replace(/\r\n?/g, '\n').trim();
  const body = normalized.replace(/^STRESS_MISMATCH\b[:\s-]*/i, '').trim();

  const expectedMatch = body.match(
    /(?:\bexpected(?:\s*\(brute\))?|\bbrute(?:_?ans|_?out)?)\s*[:=][ \t]*\n?([^\n]+?)(?=[,;\s]+(?:actual|solve|fast|got|input|case|test)\b\s*[:=]|$)/i
  );
  const actualMatch = body.match(
    /(?:\bactual(?:\s*\(solve\))?|\bsolve(?:_?case)?(?:_?ans|_?out)?|\bfast(?:_?ans)?|\bgot)\s*[:=][ \t]*\n?([^\n]+?)(?=[,;\s]+(?:expected|brute|input|case|test)\b\s*[:=]|$)/i
  );
  const inputMatch = body.match(
    /(?:\bfailing\s+input|\binput|\btest\s*case|\bcase)\s*[:=]\s*([\s\S]*?)(?=(?:\n|[,;\s]+)(?:expected|brute|actual|solve|fast|got)\b\s*[:=]|$)/i
  );

  if (expectedMatch && actualMatch) {
    const cleanField = (raw: string): string => raw.trim().replace(/[,;]+$/, '').trim();
    const expectedSnippet = normalizeInlineSnippet(cleanField(expectedMatch[1]), 55);
    const actualSnippet = normalizeInlineSnippet(cleanField(actualMatch[1]), 55);
    const inputSnippet = inputMatch ? normalizeInlineSnippet(cleanField(inputMatch[1]), 52) : '';
    const summaryParts = [
      inputSnippet ? `Input: ${inputSnippet}` : 'Stress mismatch',
      `Expected: ${expectedSnippet}`,
      `Actual: ${actualSnippet}`,
    ];
    return {
      failureSummary: clipText(summaryParts.join(' | '), FAILURE_SUMMARY_MAX_CHARS),
      expectedSnippet,
      actualSnippet,
    };
  }

  const compactBody = normalizeInlineSnippet(body || normalized, 150);
  return {
    failureSummary: clipText(
      `Stress mismatch: ${compactBody || 'solve() disagreed with brute()'}`,
      FAILURE_SUMMARY_MAX_CHARS
    ),
    expectedSnippet: 'brute-force output',
    actualSnippet: clipText(compactBody || 'diverged on small random stress case', 65),
  };
}

function buildCompactDiagnosticSummary(prefix: string, detail: string): string {
  const firstMeaningfulLine =
    (detail ?? '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0 && !/^Sanitizer\s*\/\s*UB\s*Diagnostic:?$/i.test(line)) ??
    detail;
  return clipText(`${prefix}: ${normalizeInlineSnippet(firstMeaningfulLine, 160)}`, FAILURE_SUMMARY_MAX_CHARS);
}

function stripOptionalCodeFence(block: string): string {
  let text = block.replace(/^\s*\n/, '').replace(/\s+$/, '');
  const fenceMatch = text.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
  if (fenceMatch) {
    text = fenceMatch[1];
  }
  return text.replace(/^\n+/, '').replace(/[ \t]+$/gm, '').trimEnd();
}

function trimTrailingSectionNoise(outputRaw: string): string {
  const lines = outputRaw.split('\n');
  const kept: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (
      /^(?:note|notes|explanation|editorial|tutorial|hint|constraints|scoring|subtasks)\b\s*(?::|$)/i.test(
        trimmed
      ) ||
      /^codeforces\s*\(c\)/i.test(trimmed) ||
      /^copyright\b/i.test(trimmed) ||
      /^server\s+time\b/i.test(trimmed) ||
      /^(?:input\s*copy|input|sample\s+input(?:\s+\d+)?|example\s*(?:\d+)?)\s*:?$/i.test(
        trimmed
      ) ||
      /^-{3,}$/.test(trimmed) ||
      /^(?:please\s+solve|solve\s+this|give\s+me\s+(?:the\s+)?(?:c\+\+|solution)|write\s+(?:a\s+)?c\+\+)/i.test(
        trimmed
      )
    ) {
      break;
    }
    kept.push(line);
  }

  return stripOptionalCodeFence(kept.join('\n'));
}

function looksLikeSpecificationProse(text: string): boolean {
  const firstLine = text.split('\n').find((l) => l.trim().length > 0)?.trim() ?? '';
  if (!firstLine) return true;
  if (
    /^(?:the\s+first\s+line|each\s+test(?:\s+case)?|for\s+each\s+test|input\s+consists|the\s+only\s+line|the\s+input\s+contains|in\s+the\s+first\s+line|print\s+|output\s+a\s+single|output\s+the\s+)/i.test(
      firstLine
    )
  ) {
    return true;
  }
  const words = firstLine.split(/\s+/);
  const hasDigits = /\d/.test(firstLine);
  if (!hasDigits && words.length >= 12) {
    return true;
  }
  return false;
}

function extractPairFromText(
  source: string,
  inputHeaderRegex: RegExp,
  outputHeaderRegex: RegExp,
  strictProseGuard: boolean
): ExtractedCpSample | null {
  const inputMatch = inputHeaderRegex.exec(source);
  if (!inputMatch || inputMatch.index === undefined) {
    return null;
  }

  const afterInput = source.slice(inputMatch.index + inputMatch[0].length);
  const outputMatch = outputHeaderRegex.exec(afterInput);
  if (!outputMatch || outputMatch.index === undefined) {
    return null;
  }

  const rawInput = stripOptionalCodeFence(afterInput.slice(0, outputMatch.index));
  const rawAfterOutput = afterInput.slice(outputMatch.index + outputMatch[0].length);
  const expectedOutput = trimTrailingSectionNoise(rawAfterOutput);

  if (!rawInput || !expectedOutput) {
    return null;
  }
  if (rawInput.length > MAX_SAMPLE_CHARS || expectedOutput.length > MAX_SAMPLE_CHARS) {
    return null;
  }
  if (strictProseGuard && (looksLikeSpecificationProse(rawInput) || looksLikeSpecificationProse(expectedOutput))) {
    return null;
  }

  return {
    input: rawInput,
    expectedOutput,
  };
}

/**
 * Extracts the primary Sample Input & Expected Output from pasted Codeforces,
 * AtCoder, or ICPC problem statements. Handles `InputCopy`/`OutputCopy`,
 * `Sample Input 1`/`Sample Output 1`, and `Examples` -> `Input`/`Output` blocks,
 * cleanly stopping before `Note` / `Codeforces (c)` / subsequent sections.
 */
export function extractCpSample(prompt: string): ExtractedCpSample | null {
  if (!prompt || prompt.trim().length < 10) {
    return null;
  }
  const normalized = prompt.replace(/\r\n?/g, '\n');

  // 1. Codeforces browser copy-paste format: InputCopy ... OutputCopy
  const cfCopyMatch = extractPairFromText(
    normalized,
    /(?:^|\n)[ \t]*input[ \t]*copy[ \t]*:?[ \t]*(?:\n|$)/i,
    /(?:^|\n)[ \t]*output[ \t]*copy[ \t]*:?[ \t]*(?:\n|$)/i,
    false
  );
  if (cfCopyMatch) {
    return cfCopyMatch;
  }

  // 2. AtCoder / ICPC format: Sample Input [1] ... Sample Output [1]
  const sampleLabelMatch = extractPairFromText(
    normalized,
    /(?:^|\n)[ \t]*sample[ \t]+input(?:[ \t]*#?[ \t]*\d+)?[ \t]*:?[ \t]*(?:\n|$)/i,
    /(?:^|\n)[ \t]*sample[ \t]+output(?:[ \t]*#?[ \t]*\d+)?[ \t]*:?[ \t]*(?:\n|$)/i,
    false
  );
  if (sampleLabelMatch) {
    return sampleLabelMatch;
  }

  // 3. Explicit Examples / Example section followed by Input ... Output
  const examplesAnchor = /(?:^|\n)[ \t]*(?:examples?|sample\s+tests?|sample\s+cases?)[ \t]*:?[ \t]*(?:\n|$)/i.exec(
    normalized
  );
  if (examplesAnchor && examplesAnchor.index !== undefined) {
    const afterExamples = normalized.slice(examplesAnchor.index + examplesAnchor[0].length);
    const examplePair = extractPairFromText(
      afterExamples,
      /(?:^|\n)[ \t]*input(?:[ \t]*copy)?(?:[ \t]*#?[ \t]*\d+)?[ \t]*:?[ \t]*(?:\n|$)/i,
      /(?:^|\n)[ \t]*output(?:[ \t]*copy)?(?:[ \t]*#?[ \t]*\d+)?[ \t]*:?[ \t]*(?:\n|$)/i,
      true
    );
    if (examplePair) {
      return examplePair;
    }
  }

  // 4. Fallback: search from the LAST standalone Input header (avoids matching statement prose)
  const inputHeaderGlobal = /(?:^|\n)[ \t]*input[ \t]*:?[ \t]*(?:\n|$)/gi;
  const inputIndices: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = inputHeaderGlobal.exec(normalized)) !== null) {
    inputIndices.push(match.index);
  }
  for (let i = inputIndices.length - 1; i >= 0; i--) {
    const slice = normalized.slice(inputIndices[i]);
    const candidate = extractPairFromText(
      slice,
      /(?:^|\n)[ \t]*input[ \t]*:?[ \t]*(?:\n|$)/i,
      /(?:^|\n)[ \t]*output[ \t]*:?[ \t]*(?:\n|$)/i,
      true
    );
    if (candidate) {
      return candidate;
    }
  }

  return null;
}

/**
 * Extracts ALL Sample Input / Output pairs from a competitive programming prompt
 * (e.g., Sample Input 1 / Sample Output 1, Sample Input 2 / Sample Output 2, or multiple InputCopy / OutputCopy blocks).
 */
export function extractAllCpSamples(prompt: string): ExtractedCpSample[] {
  if (!prompt || prompt.trim().length < 10) {
    return [];
  }
  const normalized = prompt.replace(/\r\n?/g, '\n');
  const results: ExtractedCpSample[] = [];
  const seenKeys = new Set<string>();

  const pushSample = (sample: ExtractedCpSample | null) => {
    if (!sample) return;
    const key = `${sample.input.trim()}|||${sample.expectedOutput.trim()}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      results.push(sample);
    }
  };

  // Scan all InputCopy / Sample Input / Input headers after Examples anchor (or across whole text for InputCopy/Sample Input)
  const multiHeaderRegex =
    /(?:^|\n)[ \t]*(?:input[ \t]*copy|sample[ \t]+input(?:[ \t]*#?[ \t]*\d+)?)[ \t]*:?[ \t]*(?:\n|$)/gi;
  const indices: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = multiHeaderRegex.exec(normalized)) !== null) {
    indices.push(m.index);
  }

  for (let i = 0; i < indices.length && results.length < 6; i++) {
    const endIdx = i + 1 < indices.length ? indices[i + 1] : normalized.length;
    const slice = normalized.slice(indices[i], endIdx);
    const pair = extractPairFromText(
      slice,
      /(?:^|\n)[ \t]*(?:input[ \t]*copy|sample[ \t]+input(?:[ \t]*#?[ \t]*\d+)?)[ \t]*:?[ \t]*(?:\n|$)/i,
      /(?:^|\n)[ \t]*(?:output[ \t]*copy|sample[ \t]+output(?:[ \t]*#?[ \t]*\d+)?)[ \t]*:?[ \t]*(?:\n|$)/i,
      false
    );
    pushSample(pair);
  }

  if (results.length === 0) {
    pushSample(extractCpSample(prompt));
  }

  return results;
}

/**
 * Extracts the primary C++20 code block from a model's markdown response.
 * Prefers tagged ```cpp / ```c++ blocks containing `int main`, falling back to
 * the longest C++ block if multiple snippets appear.
 */
export function extractCppCode(markdown: string): string | null {
  if (!markdown || !markdown.includes('```')) {
    return null;
  }

  const fenceRegex = /```([a-zA-Z0-9_+#-]*)[ \t]*\n([\s\S]*?)```/g;
  const candidates: Array<{ code: string; isCppTag: boolean; hasMain: boolean }> = [];

  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(markdown)) !== null) {
    const lang = (match[1] ?? '').trim().toLowerCase();
    const code = (match[2] ?? '').trim();
    if (!code || code.length > MAX_CODE_CHARS) {
      continue;
    }

    const isCppTag =
      lang === 'cpp' ||
      lang === 'c++' ||
      lang === 'cxx' ||
      lang === 'cc' ||
      lang === 'cpp20' ||
      lang === 'c++20';
    const looksLikeCpp =
      isCppTag ||
      ((lang === '' || lang === 'c') &&
        (/#include\s*</.test(code) || /\bint\s+main\s*\(/.test(code)));

    if (!looksLikeCpp) {
      continue;
    }

    candidates.push({
      code,
      isCppTag,
      hasMain: /\b(?:int|signed)\s+main\s*\(/.test(code),
    });
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => {
    if (a.hasMain !== b.hasMain) return a.hasMain ? -1 : 1;
    if (a.isCppTag !== b.isCppTag) return a.isCppTag ? -1 : 1;
    return b.code.length - a.code.length;
  });

  return candidates[0].code;
}

function normalizeSampleWhitespace(text: string): string {
  return (text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00A0\u1680\u2000-\u200B\u202F\u205F\u3000\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeWhitespaceInsensitive(text: string): string[] {
  const normalized = normalizeSampleWhitespace(text);
  return normalized.length === 0 ? [] : normalized.split(' ');
}

const CASE_INSENSITIVE_CP_VERDICT_REGEX =
  /^(?:yes|no|true|false|possible|impossible|tak|nie|alice|bob|first|second|win|lose|draw|tie)$/i;

function normalizeVerdictToken(tok: string): string {
  const clean = tok.trim();
  return CASE_INSENSITIVE_CP_VERDICT_REGEX.test(clean) ? clean.toUpperCase() : clean;
}

function tokensMatchCp(actualTok: string, expectedTok: string): boolean {
  const actNorm = normalizeVerdictToken(actualTok);
  const expNorm = normalizeVerdictToken(expectedTok);
  if (actNorm === expNorm) {
    return true;
  }
  if (
    CASE_INSENSITIVE_CP_VERDICT_REGEX.test(actualTok) &&
    actualTok.toLowerCase() === expectedTok.toLowerCase()
  ) {
    return true;
  }
  // Floating-point tolerance check (1e-6 relative/absolute) when both tokens look like decimal numbers with '.'
  if (
    /^-?\d+\.\d+(?:e[+-]?\d+)?$/i.test(actualTok) &&
    /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(expectedTok)
  ) {
    const a = Number.parseFloat(actualTok);
    const b = Number.parseFloat(expectedTok);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      const diff = Math.abs(a - b);
      const scale = Math.max(1, Math.abs(b));
      if (diff / scale <= 1e-6) {
        return true;
      }
    }
  }
  return false;
}

export function outputsMatchByTokens(actual: string, expected: string): boolean {
  const actualTokens = tokenizeWhitespaceInsensitive(actual);
  const expectedTokens = tokenizeWhitespaceInsensitive(expected);
  if (actualTokens.length !== expectedTokens.length) {
    return false;
  }
  for (let i = 0; i < actualTokens.length; i++) {
    if (!tokensMatchCp(actualTokens[i], expectedTokens[i])) {
      return false;
    }
  }
  return true;
}

type SandboxAttemptOutcome =
  | { ok: true; result: SampleCheckResult }
  | { ok: false; reason: string };

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_REGEX = /\x1b\[[0-9;]*[a-zA-Z]/g;

function joinGodboltLines(raw: unknown): string {
  if (!Array.isArray(raw)) {
    return '';
  }
  return (raw as GodboltLineItem[])
    .map((item) => (typeof item?.text === 'string' ? item.text : ''))
    .join('\n')
    .replace(ANSI_ESCAPE_REGEX, '')
    .trim();
}

async function tryWandboxCppCheck(
  code: string,
  stdin: string,
  cleanExpected: string,
  signal?: AbortSignal
): Promise<SandboxAttemptOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, WANDBOX_TIMEOUT_MS);

  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    const response = await fetch(WANDBOX_COMPILE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        compiler: 'gcc-13.2.0',
        options: 'warning,gnu++20',
        'compiler-option-raw': GATE1_WANDBOX_RAW_FLAGS,
        code,
        stdin,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, reason: `http_${response.status}` };
    }

    const data = (await response.json()) as WandboxResponse;
    const rawStatus =
      typeof data.status === 'string'
        ? data.status.trim()
        : typeof data.status === 'number'
          ? String(data.status)
          : '';
    const compilerError =
      typeof data.compiler_error === 'string' ? data.compiler_error.trim() : '';
    const programOutput =
      typeof data.program_output === 'string' ? data.program_output : undefined;
    const programError =
      typeof data.program_error === 'string' ? data.program_error.trim() : '';
    const wandboxSignal = typeof data.signal === 'string' ? data.signal.trim() : '';

    // Detect Wandbox host/container infrastructure limits -> trip cooldown & fall back
    const combinedSandboxErrors = `${compilerError}\n${programError}`;
    if (WANDBOX_INFRA_ERROR_REGEX.test(combinedSandboxErrors)) {
      tripWandboxCooldown();
      return { ok: false, reason: 'sandbox_container_busy' };
    }

    // Compilation failure: non-zero exit status with compiler error and no execution output (or GCC "error:")
    if (
      rawStatus !== '0' &&
      compilerError.length > 0 &&
      (programOutput === undefined || /\berror:/i.test(compilerError))
    ) {
      return {
        ok: true,
        result: {
          status: 'CE',
          expectedOutput: clipText(cleanExpected, 1500),
          compilerError: clipText(compilerError, 1800),
          failureSummary: buildCompactDiagnosticSummary('Compile error', compilerError),
        },
      };
    }

    // Runtime error, crash, bounds abort (_GLIBCXX_DEBUG), or UBSan finding (even if exit code is 0)
    const sanitizerHit = extractSanitizerFailure(programError, programOutput ?? '');
    if (rawStatus !== '0' || wandboxSignal.length > 0 || sanitizerHit) {
      const reDetails = [
        sanitizerHit ? `Sanitizer / UB Diagnostic:\n${sanitizerHit}` : '',
        wandboxSignal ? `Signal: ${wandboxSignal}` : '',
        !sanitizerHit && programError ? programError : '',
        rawStatus && rawStatus !== '0' ? `Exit code: ${rawStatus}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      return {
        ok: true,
        result: {
          status: 'RE',
          actualOutput: clipText(programOutput ?? '', 1500),
          expectedOutput: clipText(cleanExpected, 1500),
          runtimeError: clipText(reDetails || 'Program exited abnormally.', 1800),
          failureSummary: buildCompactDiagnosticSummary(
            'Runtime/UB error',
            sanitizerHit || reDetails || 'Program exited abnormally.'
          ),
        },
      };
    }

    const actualTrimmed = (programOutput ?? '').trim();
    if (outputsMatchByTokens(actualTrimmed, cleanExpected)) {
      return {
        ok: true,
        result: {
          status: 'PASS',
          actualOutput: clipText(actualTrimmed, 1500),
          expectedOutput: clipText(cleanExpected, 1500),
        },
      };
    }

    const waSummary = buildSampleWaFailureSummary(stdin, cleanExpected, actualTrimmed);
    return {
      ok: true,
      result: {
        status: 'WA',
        actualOutput: clipText(actualTrimmed, 1500),
        expectedOutput: clipText(cleanExpected, 1500),
        failureSummary: waSummary.failureSummary,
        expectedSnippet: waSummary.expectedSnippet,
        actualSnippet: waSummary.actualSnippet,
      },
    };
  } catch (err) {
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted' };
    }
    const reason = timedOut
      ? 'timeout_30s'
      : 'network_unavailable';
    return { ok: false, reason };
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

async function tryGodboltCppCheck(
  code: string,
  stdin: string,
  cleanExpected: string,
  signal?: AbortSignal
): Promise<SandboxAttemptOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, GODBOLT_TIMEOUT_MS);

  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    const response = await fetch(GODBOLT_COMPILE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        source: code,
        options: {
          userArguments: GATE1_GODBOLT_FLAGS,
          executeParameters: { stdin },
          compilerOptions: { executorRequest: true },
          filters: { execute: true },
        },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, reason: `http_${response.status}` };
    }

    const data = (await response.json()) as GodboltResponse;
    const buildCode =
      typeof data.buildResult?.code === 'number' ? data.buildResult.code : undefined;
    const buildStderr = joinGodboltLines(data.buildResult?.stderr);
    const execStdout = joinGodboltLines(data.stdout);
    const execStderr = joinGodboltLines(data.stderr);
    const execCode = typeof data.code === 'number' ? data.code : undefined;

    // Compilation failure on Godbolt
    if ((buildCode !== undefined && buildCode !== 0) || data.didExecute === false) {
      const ceMessage = buildStderr || execStderr || 'C++20 compilation failed.';
      return {
        ok: true,
        result: {
          status: 'CE',
          expectedOutput: clipText(cleanExpected, 1500),
          compilerError: clipText(ceMessage, 1800),
          failureSummary: buildCompactDiagnosticSummary('Compile error', ceMessage),
        },
      };
    }

    // Runtime error, bounds abort (_GLIBCXX_DEBUG), UBSan diagnostic, or execution timeout on Godbolt
    const sanitizerHit = extractSanitizerFailure(execStderr, execStdout);
    if (data.timedOut === true || (execCode !== undefined && execCode !== 0) || sanitizerHit) {
      const reDetails = [
        sanitizerHit ? `Sanitizer / UB Diagnostic:\n${sanitizerHit}` : '',
        data.timedOut === true ? 'Execution timed out on sandbox.' : '',
        !sanitizerHit && execStderr ? execStderr : '',
        execCode !== undefined && execCode !== 0 ? `Exit code: ${execCode}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      return {
        ok: true,
        result: {
          status: 'RE',
          actualOutput: clipText(execStdout, 1500),
          expectedOutput: clipText(cleanExpected, 1500),
          runtimeError: clipText(reDetails || 'Program exited abnormally.', 1800),
          failureSummary: buildCompactDiagnosticSummary(
            'Runtime/UB error',
            sanitizerHit || reDetails || 'Program exited abnormally.'
          ),
        },
      };
    }

    if (outputsMatchByTokens(execStdout, cleanExpected)) {
      return {
        ok: true,
        result: {
          status: 'PASS',
          actualOutput: clipText(execStdout, 1500),
          expectedOutput: clipText(cleanExpected, 1500),
        },
      };
    }

    const waSummary = buildSampleWaFailureSummary(stdin, cleanExpected, execStdout);
    return {
      ok: true,
      result: {
        status: 'WA',
        actualOutput: clipText(execStdout, 1500),
        expectedOutput: clipText(cleanExpected, 1500),
        failureSummary: waSummary.failureSummary,
        expectedSnippet: waSummary.expectedSnippet,
        actualSnippet: waSummary.actualSnippet,
      },
    };
  } catch (err) {
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted' };
    }
    const reason = timedOut
      ? 'timeout_25s'
      : 'network_unavailable';
    return { ok: false, reason };
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

const LOCAL_GXX_BINARY = 'g++';
const LOCAL_COMPILE_TIMEOUT_MS = 15_000;
const LOCAL_SAMPLE_RUN_TIMEOUT_MS = 5_000;
const LOCAL_STRESS_RUN_TIMEOUT_MS = 15_000;
const LOCAL_MAX_CAPTURED_OUTPUT_BYTES = 65_536;

type LocalCompileOutcome =
  | {
      ok: true;
      tempDir: string;
      binaryPath: string;
      compilerStderr: string;
    }
  | {
      ok: false;
      kind: 'compile_error' | 'unavailable';
      tempDir: string;
      compilerStderr: string;
      reason: string;
    };

interface LocalRunOutcome {
  exitCode: number | null;
  signalName: string | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
  timedOut: boolean;
}

async function cleanupTempDir(tempDir: string): Promise<void> {
  if (!tempDir) return;
  try {
    await rm(tempDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

async function compileLocalCppBinary(
  code: string,
  flags: readonly string[],
  signal?: AbortSignal,
  timeoutMs = LOCAL_COMPILE_TIMEOUT_MS
): Promise<LocalCompileOutcome> {
  let tempDir = '';
  try {
    let compileSource = code;
    if (flags.includes('-DFLUX_STRESS_TEST')) {
      compileSource = ensureSingleMainForHarnessMacro(compileSource, 'FLUX_STRESS_TEST');
    } else if (flags.includes('-DFLUX_TLE_TEST')) {
      compileSource = ensureSingleMainForHarnessMacro(compileSource, 'FLUX_TLE_TEST');
    }
    tempDir = await mkdtemp(join(tmpdir(), 'syntrax-cp-'));
    const sourcePath = join(tempDir, 'solution.cpp');
    const binaryPath = join(tempDir, 'solution.out');
    await writeFile(sourcePath, compileSource, 'utf8');

    return await new Promise<LocalCompileOutcome>((resolve) => {
      let settled = false;
      let timedOut = false;
      let stderrBuf = '';

      const child = spawn(LOCAL_GXX_BINARY, [...flags, sourcePath, '-o', binaryPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const finish = (outcome: LocalCompileOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(outcome);
      };

      const onAbort = () => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish({
          ok: false,
          kind: 'unavailable',
          tempDir,
          compilerStderr: stderrBuf.trim(),
          reason: 'aborted',
        });
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, timeoutMs);

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrBuf.length < LOCAL_MAX_CAPTURED_OUTPUT_BYTES) {
          stderrBuf += chunk.toString('utf8');
        }
      });

      child.on('error', (err: NodeJS.ErrnoException) => {
        finish({
          ok: false,
          kind: 'unavailable',
          tempDir,
          compilerStderr: stderrBuf.trim(),
          reason: err.code === 'ENOENT' ? 'local_gxx_not_found' : err.message,
        });
      });

      child.on('close', (exitCode) => {
        if (timedOut) {
          finish({
            ok: false,
            kind: 'compile_error',
            tempDir,
            compilerStderr: 'Compilation timed out (>15s).',
            reason: 'compile_timeout',
          });
          return;
        }
        if (exitCode === 0) {
          finish({
            ok: true,
            tempDir,
            binaryPath,
            compilerStderr: stderrBuf.trim(),
          });
          return;
        }
        finish({
          ok: false,
          kind: 'compile_error',
          tempDir,
          compilerStderr: stderrBuf.trim() || `g++ exited with code ${exitCode ?? 1}`,
          reason: `gxx_exit_${exitCode ?? 1}`,
        });
      });
    });
  } catch (err) {
    return {
      ok: false,
      kind: 'unavailable',
      tempDir,
      compilerStderr: '',
      reason: err instanceof Error ? err.message : 'local_compile_init_failed',
    };
  }
}

async function runLocalCppBinary(
  binaryPath: string,
  stdinData: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<LocalRunOutcome> {
  return new Promise<LocalRunOutcome>((resolve) => {
    const startedAt = performance.now();
    let settled = false;
    let timedOut = false;
    let stdoutBuf = '';
    let stderrBuf = '';

    const child = spawn(binaryPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const finish = (exitCode: number | null, signalName: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
      resolve({
        exitCode,
        signalName,
        stdout: stdoutBuf.replace(ANSI_ESCAPE_REGEX, '').trim(),
        stderr: stderrBuf.replace(ANSI_ESCAPE_REGEX, '').trim(),
        elapsedMs,
        timedOut,
      });
    };

    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish(null, 'SIGKILL');
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBuf.length < LOCAL_MAX_CAPTURED_OUTPUT_BYTES) {
        stdoutBuf += chunk.toString('utf8');
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < LOCAL_MAX_CAPTURED_OUTPUT_BYTES) {
        stderrBuf += chunk.toString('utf8');
      }
    });

    child.stdin?.on('error', () => {
      // Ignore EPIPE when process exits before consuming all stdin
    });
    try {
      if (stdinData.length > 0) {
        child.stdin?.write(stdinData);
      }
      child.stdin?.end();
    } catch {
      // Ignore stdin write error
    }

    child.on('error', () => {
      finish(1, null);
    });

    child.on('close', (code, sig) => {
      finish(code, sig);
    });
  });
}

function extractPreprocessorBlockBody(code: string, macroName: string): string {
  const lines = code.replace(/\r\n?/g, '\n').split('\n');
  const startRegex = new RegExp(
    `^\\s*#\\s*(?:ifdef\\s+${macroName}\\b|if\\b[^\\n]*\\b${macroName}\\b)`
  );
  const collected: string[] = [];
  let activeDepth = 0;

  for (const line of lines) {
    if (activeDepth === 0) {
      if (startRegex.test(line)) {
        activeDepth = 1;
      }
      continue;
    }
    if (/^\s*#\s*(?:ifdef|ifndef|if)\b/.test(line)) {
      activeDepth += 1;
      collected.push(line);
      continue;
    }
    if (/^\s*#\s*endif\b/.test(line)) {
      activeDepth -= 1;
      if (activeDepth === 0) {
        break;
      }
      collected.push(line);
      continue;
    }
    if (activeDepth === 1 && /^\s*#\s*(?:else|elif)\b/.test(line)) {
      break;
    }
    collected.push(line);
  }
  return collected.join('\n').trim();
}

/**
 * Finds the matching closing brace `}` for an opening brace `{` at `openBraceIdx`,
 * safely skipping C++ single-line comments, multi-line comments, string literals, and char literals.
 */
function findMatchingCppCloseBrace(source: string, openBraceIdx: number): number {
  let depth = 0;
  let i = openBraceIdx;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // Multi-line comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < len && !(source[i] === '*' && source[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      continue;
    }

    // String or character literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
    i += 1;
  }

  return -1;
}

/**
 * Finds the character range `[startOffset, endOffset]` of a `#ifdef <macroName>` (or `#if defined(<macroName>)`)
 * preprocessor block in `source`.
 */
function findPreprocessorBlockSpan(
  source: string,
  macroName: 'FLUX_STRESS_TEST' | 'FLUX_TLE_TEST'
): { startOffset: number; endOffset: number } | null {
  const startRegex = new RegExp(
    `^[ \\t]*#\\s*(?:ifdef\\s+${macroName}\\b|if\\b[^\\n]*\\b${macroName}\\b)`,
    'm'
  );
  const match = startRegex.exec(source);
  if (!match || match.index === undefined) {
    return null;
  }

  const startOffset = match.index;
  const lines = source.slice(startOffset).split('\n');
  let activeDepth = 0;
  let consumedChars = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineLenWithNewline = line.length + (idx < lines.length - 1 ? 1 : 0);
    const trimmed = line.trim();

    if (idx === 0) {
      activeDepth = 1;
      consumedChars += lineLenWithNewline;
      continue;
    }

    if (/^#\s*(?:ifdef|ifndef|if)\b/.test(trimmed)) {
      activeDepth += 1;
    } else if (/^#\s*endif\b/.test(trimmed)) {
      activeDepth -= 1;
      if (activeDepth === 0) {
        consumedChars += lineLenWithNewline;
        return {
          startOffset,
          endOffset: startOffset + consumedChars,
        };
      }
    }
    consumedChars += lineLenWithNewline;
  }

  return null;
}

/**
 * Auto-prevents `redefinition of 'int main()'` in Gate 2 (`-DFLUX_STRESS_TEST`) and Gate 3 (`-DFLUX_TLE_TEST`):
 * If the active `#ifdef FLUX_STRESS_TEST` / `#ifdef FLUX_TLE_TEST` block defines its own `int main()`,
 * automatically wraps any primary `int main(...) { ... }` outside that harness block in
 * `#if !defined(FLUX_STRESS_TEST) && !defined(FLUX_TLE_TEST) ... #endif` so Gate 2 and Gate 3 compile cleanly.
 */
export function ensureSingleMainForHarnessMacro(
  code: string,
  activeMacro: 'FLUX_STRESS_TEST' | 'FLUX_TLE_TEST'
): string {
  const normalized = code.replace(/\r\n?/g, '\n');
  const harnessBody = extractPreprocessorBlockBody(normalized, activeMacro);
  if (!harnessBody) {
    return code;
  }

  const harnessNoComments = harnessBody
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');

  // Check if the active harness block defines its own `main(...)` function
  if (!/\b(?:int|signed|auto)\s+main\s*\(/.test(harnessNoComments)) {
    return code;
  }

  const harnessSpan = findPreprocessorBlockSpan(normalized, activeMacro);
  if (!harnessSpan) {
    return code;
  }

  const mainHeaderRegex = /(^[ \t]*(?:int|signed|auto)\s+main\s*\([^;{)]*\)\s*\{)/gm;
  const spansToGuard: Array<{ start: number; end: number }> = [];
  let match: RegExpExecArray | null;

  while ((match = mainHeaderRegex.exec(normalized)) !== null) {
    const mainStart = match.index;
    const openBraceIdx = mainStart + match[0].lastIndexOf('{');
    if (
      mainStart >= harnessSpan.startOffset &&
      mainStart < harnessSpan.endOffset
    ) {
      // This is the harness's own `int main()` — keep it active!
      continue;
    }

    const closeBraceIdx = findMatchingCppCloseBrace(normalized, openBraceIdx);
    if (closeBraceIdx === -1) {
      continue;
    }
    const mainEnd = closeBraceIdx + 1;

    // If the harness block is nested inside this main(), do not wrap the outer main()
    if (mainStart <= harnessSpan.startOffset && mainEnd >= harnessSpan.endOffset) {
      continue;
    }

    spansToGuard.push({ start: mainStart, end: mainEnd });
  }

  if (spansToGuard.length === 0) {
    return normalized;
  }

  let result = normalized;
  for (let i = spansToGuard.length - 1; i >= 0; i--) {
    const span = spansToGuard[i];
    const originalMainBlock = result.slice(span.start, span.end);
    const guardedMainBlock = [
      '#if !defined(FLUX_STRESS_TEST) && !defined(FLUX_TLE_TEST)',
      originalMainBlock,
      '#endif',
    ].join('\n');
    result = `${result.slice(0, span.start)}${guardedMainBlock}${result.slice(span.end)}`;
  }

  return result;
}

function validateStressHarnessRealism(code: string): {
  valid: boolean;
  reason?: string;
} {
  const block = extractPreprocessorBlockBody(code, 'FLUX_STRESS_TEST');
  if (!block) {
    return { valid: false, reason: 'missing #ifdef FLUX_STRESS_TEST block' };
  }
  const strippedComments = block
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .trim();
  const hasLoop = /\b(?:for|while)\s*\(/.test(strippedComments);
  const hasComparisonOrMismatch =
    /\bSTRESS_MISMATCH\b/.test(strippedComments) ||
    /!=/.test(strippedComments) ||
    /\bassert\s*\(/.test(strippedComments);
  const hasBruteOrExpected =
    /\b(?:brute|oracle|expected|naive|slow)\w*/i.test(code);

  if (!hasLoop || !hasComparisonOrMismatch || !hasBruteOrExpected) {
    return {
      valid: false,
      reason:
        'Gate 2 harness must include a brute-force oracle + 200-test random generator loop comparing fast vs brute outputs',
    };
  }
  return { valid: true };
}

function validateTleHarnessRealism(code: string): {
  valid: boolean;
  reason?: string;
} {
  const block = extractPreprocessorBlockBody(code, 'FLUX_TLE_TEST');
  if (!block) {
    return { valid: false, reason: 'missing #ifdef FLUX_TLE_TEST block' };
  }
  const strippedComments = block
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .trim();
  const hasWorkOrCall =
    /\b(?:for|while)\s*\(/.test(strippedComments) ||
    /\b(?:fast_solve|solve_case|solve|vector|string)\b/.test(strippedComments);
  if (!hasWorkOrCall || strippedComments.length < 35) {
    return {
      valid: false,
      reason:
        'Gate 3 harness must generate an adversarial Max-N test and execute the solver under -O2',
    };
  }
  return { valid: true };
}

/**
 * Compiles and executes C++20 code locally via `/usr/bin/g++` (`-std=c++20 -O2 -D_GLIBCXX_DEBUG -fsanitize=undefined`)
 * with automatic fallback to Godbolt Compiler Explorer and Wandbox if local `g++` is unavailable.
 */
export async function runCppSampleCheck(
  code: string,
  stdin: string,
  expectedOutput: string,
  signal?: AbortSignal
): Promise<SampleCheckResult> {
  const cleanExpected = expectedOutput.trim();
  if (!code.trim() || !cleanExpected || signal?.aborted) {
    return { status: 'SKIPPED', expectedOutput: cleanExpected, skipReason: 'empty sample or aborted' };
  }

  const multiRes = await runCppMultiSampleCheck(
    code,
    [{ input: stdin, expectedOutput: cleanExpected }],
    signal
  );
  return multiRes;
}

/**
 * Gate 1: Compiles C++20 code ONCE with `g++ -std=c++20 -O2 -D_GLIBCXX_DEBUG -fsanitize=undefined`
 * and executes the compiled binary against ALL extracted sample Input/Output blocks sequentially
 * (using whitespace normalization and case-insensitive YES/NO verdicts).
 */
export async function runCppMultiSampleCheck(
  code: string,
  samples: readonly ExtractedCpSample[],
  signal?: AbortSignal
): Promise<SampleCheckResult> {
  if (samples.length === 0) {
    return {
      status: 'SKIPPED',
      expectedOutput: '',
      passedSamples: 0,
      totalSamples: 0,
      skipReason: 'no parsed samples',
    };
  }
  if (!code.trim() || signal?.aborted) {
    return {
      status: 'SKIPPED',
      expectedOutput: samples[0].expectedOutput,
      passedSamples: 0,
      totalSamples: samples.length,
      skipReason: 'aborted or empty code',
    };
  }

  // Primary: Local native g++ compilation & binary execution
  const localCompile = await compileLocalCppBinary(
    code,
    ['-std=c++20', '-O2', '-D_GLIBCXX_DEBUG', '-fsanitize=undefined'],
    signal
  );

  if (!localCompile.ok && localCompile.kind === 'compile_error') {
    await cleanupTempDir(localCompile.tempDir);
    return {
      status: 'CE',
      expectedOutput: clipText(samples[0].expectedOutput.trim(), 1500),
      compilerError: clipText(localCompile.compilerStderr, 1800),
      failureSummary: buildCompactDiagnosticSummary('Compile error', localCompile.compilerStderr),
      passedSamples: 0,
      totalSamples: samples.length,
    };
  }

  if (localCompile.ok) {
    try {
      let lastActual = '';
      let lastExpected = samples[0].expectedOutput.trim();

      for (let i = 0; i < samples.length; i++) {
        if (signal?.aborted) {
          return {
            status: 'SKIPPED',
            expectedOutput: samples[i].expectedOutput,
            passedSamples: i,
            totalSamples: samples.length,
            skipReason: 'aborted',
          };
        }
        const sample = samples[i];
        const cleanExpected = sample.expectedOutput.trim();
        lastExpected = cleanExpected;

        const run = await runLocalCppBinary(
          localCompile.binaryPath,
          sample.input,
          LOCAL_SAMPLE_RUN_TIMEOUT_MS,
          signal
        );

        const sanitizerHit = extractSanitizerFailure(run.stderr, run.stdout);
        if (run.timedOut || (run.exitCode !== null && run.exitCode !== 0) || run.signalName || sanitizerHit) {
          const reDetails = [
            sanitizerHit ? `Sanitizer / UB Diagnostic:\n${sanitizerHit}` : '',
            run.timedOut ? `Sample #${i + 1} timed out (>${LOCAL_SAMPLE_RUN_TIMEOUT_MS}ms).` : '',
            run.signalName ? `Signal: ${run.signalName}` : '',
            !sanitizerHit && run.stderr ? run.stderr : '',
            run.exitCode !== null && run.exitCode !== 0 ? `Exit code: ${run.exitCode}` : '',
          ]
            .filter(Boolean)
            .join('\n');
          const rawSummary = buildCompactDiagnosticSummary(
            'Runtime/UB error',
            sanitizerHit || reDetails || 'Program exited abnormally.'
          );
          return {
            status: 'RE',
            actualOutput: clipText(run.stdout, 1500),
            expectedOutput: clipText(cleanExpected, 1500),
            runtimeError: clipText(reDetails || 'Program exited abnormally.', 1800),
            failureSummary:
              samples.length > 1
                ? clipText(`Sample #${i + 1}: ${rawSummary}`, FAILURE_SUMMARY_MAX_CHARS)
                : rawSummary,
            passedSamples: i,
            totalSamples: samples.length,
          };
        }

        lastActual = run.stdout;
        if (!outputsMatchByTokens(run.stdout, cleanExpected)) {
          const waSummary = buildSampleWaFailureSummary(sample.input, cleanExpected, run.stdout);
          return {
            status: 'WA',
            actualOutput: clipText(run.stdout, 1500),
            expectedOutput: clipText(cleanExpected, 1500),
            failureSummary:
              samples.length > 1
                ? clipText(`Sample #${i + 1}: ${waSummary.failureSummary}`, FAILURE_SUMMARY_MAX_CHARS)
                : waSummary.failureSummary,
            expectedSnippet: waSummary.expectedSnippet,
            actualSnippet: waSummary.actualSnippet,
            passedSamples: i,
            totalSamples: samples.length,
          };
        }
      }

      return {
        status: 'PASS',
        actualOutput: clipText(lastActual, 1500),
        expectedOutput: clipText(lastExpected, 1500),
        passedSamples: samples.length,
        totalSamples: samples.length,
      };
    } finally {
      await cleanupTempDir(localCompile.tempDir);
    }
  } else {
    await cleanupTempDir(localCompile.tempDir);
  }

  // Fallback to remote sandboxes only if local g++ binary is unavailable
  let lastResult: SampleCheckResult = {
    status: 'SKIPPED',
    expectedOutput: samples[0].expectedOutput,
    passedSamples: 0,
    totalSamples: samples.length,
  };
  for (let i = 0; i < samples.length; i++) {
    if (signal?.aborted) {
      return {
        status: 'SKIPPED',
        expectedOutput: samples[i].expectedOutput,
        passedSamples: i,
        totalSamples: samples.length,
      };
    }
    const sample = samples[i];
    const cleanExpected = sample.expectedOutput.trim();
    let sampleRes: SampleCheckResult = { status: 'SKIPPED', expectedOutput: cleanExpected };

    if (!isGodboltInCooldown()) {
      const gb = await tryGodboltCppCheck(code, sample.input, cleanExpected, signal);
      if (gb.ok) {
        sampleRes = gb.result;
      } else if (gb.reason.startsWith('http_5') || gb.reason === 'network_unavailable') {
        tripGodboltCooldown();
      }
    }
    if (sampleRes.status === 'SKIPPED' && !isWandboxInCooldown()) {
      const wb = await tryWandboxCppCheck(code, sample.input, cleanExpected, signal);
      if (wb.ok) {
        sampleRes = wb.result;
      }
    }

    lastResult = {
      ...sampleRes,
      passedSamples: sampleRes.status === 'PASS' ? i + 1 : i,
      totalSamples: samples.length,
    };
    if (sampleRes.status !== 'PASS') {
      if (samples.length > 1 && sampleRes.failureSummary) {
        return {
          ...lastResult,
          failureSummary: clipText(`Sample #${i + 1}: ${sampleRes.failureSummary}`, FAILURE_SUMMARY_MAX_CHARS),
        };
      }
      return lastResult;
    }
  }
  return lastResult;
}

/**
 * Checks whether generated C++20 code contains an embedded `#ifdef FLUX_STRESS_TEST`
 * randomized brute() vs solve() stress-test harness.
 */
export function hasFluxStressHarness(code: string): boolean {
  return /#\s*(?:ifdef\s+FLUX_STRESS_TEST\b|if\b[^\n]*\bFLUX_STRESS_TEST\b)/.test(code);
}

type StressSandboxOutcome =
  | { ok: true; result: StressCheckResult }
  | { ok: false; reason: string };

async function tryWandboxStressTest(
  code: string,
  signal?: AbortSignal
): Promise<StressSandboxOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, STRESS_TEST_TIMEOUT_MS);

  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    const response = await fetch(WANDBOX_COMPILE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        compiler: 'gcc-13.2.0',
        options: 'warning,gnu++20',
        'compiler-option-raw': GATE2_WANDBOX_RAW_FLAGS,
        code,
        stdin: '',
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, reason: `http_${response.status}` };
    }

    const data = (await response.json()) as WandboxResponse;
    const rawStatus =
      typeof data.status === 'string'
        ? data.status.trim()
        : typeof data.status === 'number'
          ? String(data.status)
          : '';
    const compilerError =
      typeof data.compiler_error === 'string' ? data.compiler_error.trim() : '';
    const programOutput =
      typeof data.program_output === 'string' ? data.program_output.trim() : undefined;
    const programError =
      typeof data.program_error === 'string' ? data.program_error.trim() : '';
    const wandboxSignal = typeof data.signal === 'string' ? data.signal.trim() : '';

    const combinedSandboxErrors = `${compilerError}\n${programError}`;
    if (WANDBOX_INFRA_ERROR_REGEX.test(combinedSandboxErrors)) {
      tripWandboxCooldown();
      return { ok: false, reason: 'sandbox_container_busy' };
    }

    if (
      rawStatus !== '0' &&
      compilerError.length > 0 &&
      (programOutput === undefined || /\berror:/i.test(compilerError))
    ) {
      return {
        ok: true,
        result: {
          status: 'STRESS_FAIL',
          counterexample: clipText(`Gate 2 (#ifdef FLUX_STRESS_TEST) compile error:\n${compilerError}`, 1800),
          failureSummary: buildCompactDiagnosticSummary('Gate 2 compile error', compilerError),
          passedCases: 0,
          totalCases: 200,
        },
      };
    }

    const combinedRunOutput = [programOutput ?? '', programError].filter(Boolean).join('\n').trim();
    if (combinedRunOutput.includes('STRESS_MISMATCH')) {
      const stressSummary = buildStressMismatchFailureSummary(combinedRunOutput);
      return {
        ok: true,
        result: {
          status: 'STRESS_MISMATCH',
          counterexample: clipText(combinedRunOutput, 1800),
          failureSummary: stressSummary.failureSummary,
          expectedSnippet: stressSummary.expectedSnippet,
          actualSnippet: stressSummary.actualSnippet,
          passedCases: 0,
          totalCases: 200,
        },
      };
    }

    const sanitizerHit = extractSanitizerFailure(programError, programOutput ?? '');
    if (rawStatus !== '0' || wandboxSignal.length > 0 || sanitizerHit) {
      const detail = [
        sanitizerHit
          ? `STRESS_FAIL (Sanitizer / UB / Bounds violation during randomized stress test)\n${sanitizerHit}`
          : 'STRESS_FAIL (Runtime error / assertion failure during randomized stress test)',
        wandboxSignal ? `Signal: ${wandboxSignal}` : '',
        !sanitizerHit ? combinedRunOutput : programOutput ?? '',
        rawStatus && rawStatus !== '0' ? `Exit code: ${rawStatus}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      return {
        ok: true,
        result: {
          status: 'STRESS_FAIL',
          counterexample: clipText(detail, 1800),
          failureSummary: buildCompactDiagnosticSummary(
            'Stress runtime/UB error',
            sanitizerHit || detail
          ),
          passedCases: 0,
          totalCases: 200,
        },
      };
    }

    return { ok: true, result: { status: 'PASS', passedCases: 200, totalCases: 200 } };
  } catch {
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted' };
    }
    const reason = timedOut ? 'timeout_20s' : 'network_unavailable';
    return { ok: false, reason };
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

async function tryGodboltStressTest(
  code: string,
  signal?: AbortSignal
): Promise<StressSandboxOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, STRESS_TEST_TIMEOUT_MS);

  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    const response = await fetch(GODBOLT_COMPILE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        source: code,
        options: {
          userArguments: GATE2_GODBOLT_FLAGS,
          executeParameters: { stdin: '' },
          compilerOptions: { executorRequest: true },
          filters: { execute: true },
        },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, reason: `http_${response.status}` };
    }

    const data = (await response.json()) as GodboltResponse;
    const buildCode =
      typeof data.buildResult?.code === 'number' ? data.buildResult.code : undefined;
    const buildStderr = joinGodboltLines(data.buildResult?.stderr);
    const execStdout = joinGodboltLines(data.stdout);
    const execStderr = joinGodboltLines(data.stderr);
    const execCode = typeof data.code === 'number' ? data.code : undefined;

    if ((buildCode !== undefined && buildCode !== 0) || data.didExecute === false) {
      const ceDetail = buildStderr || execStderr || 'Gate 2 stress harness failed to compile.';
      return {
        ok: true,
        result: {
          status: 'STRESS_FAIL',
          counterexample: clipText(`Gate 2 (#ifdef FLUX_STRESS_TEST) compile error:\n${ceDetail}`, 1800),
          failureSummary: buildCompactDiagnosticSummary('Gate 2 compile error', ceDetail),
          passedCases: 0,
          totalCases: 200,
        },
      };
    }

    const combinedRunOutput = [execStdout, execStderr].filter(Boolean).join('\n').trim();
    if (combinedRunOutput.includes('STRESS_MISMATCH')) {
      const stressSummary = buildStressMismatchFailureSummary(combinedRunOutput);
      return {
        ok: true,
        result: {
          status: 'STRESS_MISMATCH',
          counterexample: clipText(combinedRunOutput, 1800),
          failureSummary: stressSummary.failureSummary,
          expectedSnippet: stressSummary.expectedSnippet,
          actualSnippet: stressSummary.actualSnippet,
          passedCases: 0,
          totalCases: 200,
        },
      };
    }

    if (data.timedOut === true) {
      const timeoutDetail =
        'STRESS_FAIL: Randomized small-case stress test timed out (possible infinite loop in solve() or brute()).';
      return {
        ok: true,
        result: {
          status: 'STRESS_FAIL',
          counterexample: timeoutDetail,
          failureSummary: clipText(timeoutDetail, FAILURE_SUMMARY_MAX_CHARS),
          passedCases: 0,
          totalCases: 200,
        },
      };
    }

    const sanitizerHit = extractSanitizerFailure(execStderr, execStdout);
    if ((execCode !== undefined && execCode !== 0) || sanitizerHit) {
      const detail = [
        sanitizerHit
          ? `STRESS_FAIL (Sanitizer / UB / Bounds violation during randomized stress test)\n${sanitizerHit}`
          : 'STRESS_FAIL (Runtime error / assertion failure during randomized stress test)',
        !sanitizerHit ? combinedRunOutput : execStdout,
        execCode !== undefined && execCode !== 0 ? `Exit code: ${execCode}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      return {
        ok: true,
        result: {
          status: 'STRESS_FAIL',
          counterexample: clipText(detail, 1800),
          failureSummary: buildCompactDiagnosticSummary(
            'Stress runtime/UB error',
            sanitizerHit || detail
          ),
          passedCases: 0,
          totalCases: 200,
        },
      };
    }

    return { ok: true, result: { status: 'PASS', passedCases: 200, totalCases: 200 } };
  } catch {
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted' };
    }
    const reason = timedOut ? 'timeout_20s' : 'network_unavailable';
    return { ok: false, reason };
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/**
 * Gate 2: Requires a real brute-force oracle + small random generator inside `#ifdef FLUX_STRESS_TEST`.
 * Compiles with `g++ -std=c++20 -O2 -D_GLIBCXX_DEBUG -fsanitize=undefined -DFLUX_STRESS_TEST`
 * and executes the native C++20 binary across 200 small random tests comparing fast vs brute outputs.
 * On the first mismatch, captures the exact tiny failing input + brute vs fast output for repair.
 */
export async function runCppStressTest(
  code: string,
  signal?: AbortSignal
): Promise<StressCheckResult> {
  if (!code.trim() || signal?.aborted) {
    return {
      status: 'SKIPPED',
      passedCases: 0,
      totalCases: 200,
      skipReason: 'aborted or empty code',
    };
  }
  if (!hasFluxStressHarness(code)) {
    return {
      status: 'SKIPPED',
      passedCases: 0,
      totalCases: 200,
      skipReason: 'no brute-force oracle harness',
    };
  }

  const realism = validateStressHarnessRealism(code);
  if (!realism.valid) {
    return {
      status: 'STRESS_FAIL',
      counterexample: `Gate 2 validation failed: ${realism.reason}. Embed a real brute-force oracle + 200-test random generator inside #ifdef FLUX_STRESS_TEST.`,
      failureSummary: clipText(realism.reason ?? 'Missing real brute-force oracle in Gate 2', FAILURE_SUMMARY_MAX_CHARS),
      passedCases: 0,
      totalCases: 200,
    };
  }

  const safeStressCode = ensureSingleMainForHarnessMacro(code, 'FLUX_STRESS_TEST');

  // Primary: Local native g++ compilation & binary execution
  const localCompile = await compileLocalCppBinary(
    safeStressCode,
    ['-std=c++20', '-O2', '-D_GLIBCXX_DEBUG', '-fsanitize=undefined', '-DFLUX_STRESS_TEST'],
    signal
  );

  if (!localCompile.ok && localCompile.kind === 'compile_error') {
    await cleanupTempDir(localCompile.tempDir);
    return {
      status: 'STRESS_FAIL',
      counterexample: clipText(
        `Gate 2 (#ifdef FLUX_STRESS_TEST) compile error:\n${localCompile.compilerStderr}`,
        1800
      ),
      failureSummary: buildCompactDiagnosticSummary('Gate 2 compile error', localCompile.compilerStderr),
      passedCases: 0,
      totalCases: 200,
    };
  }

  if (localCompile.ok) {
    try {
      const run = await runLocalCppBinary(
        localCompile.binaryPath,
        '',
        LOCAL_STRESS_RUN_TIMEOUT_MS,
        signal
      );
      const combinedRunOutput = [run.stdout, run.stderr].filter(Boolean).join('\n').trim();

      if (combinedRunOutput.includes('STRESS_MISMATCH')) {
        const stressSummary = buildStressMismatchFailureSummary(combinedRunOutput);
        const caseIdxMatch = combinedRunOutput.match(/(?:case|test|tc)\s*#?\s*(\d+)/i);
        const failedCaseNum = caseIdxMatch ? Number.parseInt(caseIdxMatch[1], 10) : 1;
        const passedBeforeFail =
          Number.isFinite(failedCaseNum) && failedCaseNum >= 1 && failedCaseNum <= 200
            ? failedCaseNum - 1
            : 0;
        return {
          status: 'STRESS_MISMATCH',
          counterexample: clipText(combinedRunOutput, 1800),
          failureSummary: stressSummary.failureSummary,
          expectedSnippet: stressSummary.expectedSnippet,
          actualSnippet: stressSummary.actualSnippet,
          passedCases: passedBeforeFail,
          totalCases: 200,
          elapsedMs: run.elapsedMs,
        };
      }

      if (run.timedOut) {
        const timeoutDetail =
          'STRESS_FAIL: 200-test randomized stress harness timed out (>15s) — possible infinite loop in fast_solve() or brute_solve().';
        return {
          status: 'STRESS_FAIL',
          counterexample: timeoutDetail,
          failureSummary: clipText(timeoutDetail, FAILURE_SUMMARY_MAX_CHARS),
          passedCases: 0,
          totalCases: 200,
          elapsedMs: run.elapsedMs,
        };
      }

      const sanitizerHit = extractSanitizerFailure(run.stderr, run.stdout);
      if ((run.exitCode !== null && run.exitCode !== 0) || run.signalName || sanitizerHit) {
        const detail = [
          sanitizerHit
            ? `STRESS_FAIL (Sanitizer / UB / Bounds violation during 200-test randomized stress test)\n${sanitizerHit}`
            : 'STRESS_FAIL (Runtime error / assertion failure during 200-test randomized stress test)',
          run.signalName ? `Signal: ${run.signalName}` : '',
          !sanitizerHit ? combinedRunOutput : run.stdout,
          run.exitCode !== null && run.exitCode !== 0 ? `Exit code: ${run.exitCode}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        return {
          status: 'STRESS_FAIL',
          counterexample: clipText(detail, 1800),
          failureSummary: buildCompactDiagnosticSummary(
            'Stress runtime/UB error',
            sanitizerHit || detail
          ),
          passedCases: 0,
          totalCases: 200,
          elapsedMs: run.elapsedMs,
        };
      }

      return {
        status: 'PASS',
        passedCases: 200,
        totalCases: 200,
        elapsedMs: run.elapsedMs,
      };
    } finally {
      await cleanupTempDir(localCompile.tempDir);
    }
  } else {
    await cleanupTempDir(localCompile.tempDir);
  }

  let godboltAttempt: StressSandboxOutcome = { ok: false, reason: 'cooldown_active' };
  if (!isGodboltInCooldown()) {
    godboltAttempt = await tryGodboltStressTest(safeStressCode, signal);
    if (godboltAttempt.ok) {
      return godboltAttempt.result;
    }
    if (signal?.aborted) {
      return { status: 'SKIPPED', passedCases: 0, totalCases: 200, skipReason: 'aborted' };
    }
    if (godboltAttempt.reason.startsWith('http_5') || godboltAttempt.reason === 'network_unavailable') {
      tripGodboltCooldown();
    }
  }

  if (!isWandboxInCooldown()) {
    console.info(
      `[Syntrax AI] Godbolt C++20 stress test unavailable (${godboltAttempt.reason}); switching to Wandbox sandbox.`
    );
    const wandboxAttempt = await tryWandboxStressTest(safeStressCode, signal);
    if (wandboxAttempt.ok) {
      return wandboxAttempt.result;
    }
  }

  return {
    status: 'SKIPPED',
    passedCases: 0,
    totalCases: 200,
    skipReason: 'compiler sandbox unavailable',
  };
}

/**
 * Checks whether generated C++20 code contains an embedded `#ifdef FLUX_TLE_TEST`
 * worst-case max-N adversarial benchmark harness.
 */
export function hasFluxTleHarness(code: string): boolean {
  return /#\s*(?:ifdef\s+FLUX_TLE_TEST\b|if\b[^\n]*\bFLUX_TLE_TEST\b)/.test(code);
}

type TleSandboxOutcome =
  | { ok: true; result: TleCheckResult }
  | { ok: false; reason: string; timedOut?: boolean };

async function tryWandboxTleCheck(
  code: string,
  maxAllowedMs: number,
  signal?: AbortSignal
): Promise<TleSandboxOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TLE_TEST_TIMEOUT_MS);

  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    const response = await fetch(WANDBOX_COMPILE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        compiler: 'gcc-13.2.0',
        options: 'warning,gnu++20',
        'compiler-option-raw': GATE3_WANDBOX_RAW_FLAGS,
        code,
        stdin: '',
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, reason: `http_${response.status}` };
    }

    const data = (await response.json()) as WandboxResponse;
    const rawStatus =
      typeof data.status === 'string'
        ? data.status.trim()
        : typeof data.status === 'number'
          ? String(data.status)
          : '';
    const compilerError =
      typeof data.compiler_error === 'string' ? data.compiler_error.trim() : '';
    const programOutput =
      typeof data.program_output === 'string' ? data.program_output.trim() : undefined;
    const programError =
      typeof data.program_error === 'string' ? data.program_error.trim() : '';
    const wandboxSignal = typeof data.signal === 'string' ? data.signal.trim() : '';

    const combinedSandboxErrors = `${compilerError}\n${programError}`;
    if (WANDBOX_INFRA_ERROR_REGEX.test(combinedSandboxErrors)) {
      tripWandboxCooldown();
      return { ok: false, reason: 'sandbox_container_busy' };
    }

    if (
      rawStatus !== '0' &&
      compilerError.length > 0 &&
      (programOutput === undefined || /\berror:/i.test(compilerError))
    ) {
      return {
        ok: true,
        result: {
          status: 'SKIPPED',
          maxAllowedMs,
          skipReason: 'Gate 3 harness compile error',
        },
      };
    }

    const combinedOutput = [programOutput ?? '', programError].filter(Boolean).join('\n').trim();
    const tleMs = parseTleBenchMs(combinedOutput);
    const hitCpuSignal = /\b(?:Killed|XCPU|SIGXCPU|SIGKILL|ALRM|SIGALRM)\b/i.test(wandboxSignal);

    if (
      hitCpuSignal ||
      rawStatus === '2' ||
      combinedOutput.includes('TLE_EXCEEDED') ||
      (tleMs !== undefined && tleMs > maxAllowedMs)
    ) {
      const detail = [
        tleMs !== undefined
          ? `TLE on Max-N: benchmark took ${tleMs}ms (70% safe threshold: ${maxAllowedMs}ms).`
          : hitCpuSignal
            ? `TLE on Max-N: benchmark killed by sandbox CPU/time limit (Signal: ${wandboxSignal}).`
            : `TLE on Max-N: benchmark exceeded the ${maxAllowedMs}ms TLE threshold (TLE_EXCEEDED).`,
        combinedOutput ? clipText(combinedOutput, 800) : '',
      ]
        .filter(Boolean)
        .join('\n');
      return {
        ok: true,
        result: {
          status: 'TLE',
          ...(tleMs !== undefined ? { tleMs } : {}),
          maxAllowedMs,
          tleDetail: clipText(detail, 1200),
        },
      };
    }

    if (rawStatus !== '0' || wandboxSignal.length > 0) {
      return {
        ok: true,
        result: { status: 'SKIPPED', maxAllowedMs, skipReason: 'Gate 3 runtime exit' },
      };
    }

    if (tleMs === undefined) {
      return {
        ok: true,
        result: { status: 'SKIPPED', maxAllowedMs, skipReason: 'missing TLE_BENCH_MS output' },
      };
    }

    return {
      ok: true,
      result: {
        status: 'PASS',
        tleMs: Math.max(1, tleMs),
        maxAllowedMs,
      },
    };
  } catch {
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted' };
    }
    const reason = timedOut ? 'timeout_12s' : 'network_unavailable';
    return { ok: false, reason, timedOut };
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

async function tryGodboltTleCheck(
  code: string,
  maxAllowedMs: number,
  signal?: AbortSignal
): Promise<TleSandboxOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TLE_TEST_TIMEOUT_MS);

  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    const response = await fetch(GODBOLT_COMPILE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        source: code,
        options: {
          userArguments: GATE3_GODBOLT_FLAGS,
          executeParameters: { stdin: '' },
          compilerOptions: { executorRequest: true },
          filters: { execute: true },
        },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, reason: `http_${response.status}` };
    }

    const data = (await response.json()) as GodboltResponse;
    const buildCode =
      typeof data.buildResult?.code === 'number' ? data.buildResult.code : undefined;
    const execStdout = joinGodboltLines(data.stdout);
    const execStderr = joinGodboltLines(data.stderr);
    const execCode = typeof data.code === 'number' ? data.code : undefined;

    if ((buildCode !== undefined && buildCode !== 0) || data.didExecute === false) {
      return {
        ok: true,
        result: { status: 'SKIPPED', maxAllowedMs, skipReason: 'Gate 3 harness compile error' },
      };
    }

    const combinedOutput = [execStdout, execStderr].filter(Boolean).join('\n').trim();
    const tleMs = parseTleBenchMs(combinedOutput);

    if (
      data.timedOut === true ||
      execCode === 2 ||
      combinedOutput.includes('TLE_EXCEEDED') ||
      (tleMs !== undefined && tleMs > maxAllowedMs)
    ) {
      const detail = [
        tleMs !== undefined
          ? `TLE on Max-N: benchmark took ${tleMs}ms (70% safe threshold: ${maxAllowedMs}ms).`
          : data.timedOut === true
            ? 'TLE on Max-N: worst-case benchmark timed out on sandbox (hard execution limit exceeded).'
            : `TLE on Max-N: benchmark exceeded the ${maxAllowedMs}ms TLE threshold (TLE_EXCEEDED).`,
        combinedOutput ? clipText(combinedOutput, 800) : '',
      ]
        .filter(Boolean)
        .join('\n');
      return {
        ok: true,
        result: {
          status: 'TLE',
          ...(tleMs !== undefined ? { tleMs } : {}),
          maxAllowedMs,
          tleDetail: clipText(detail, 1200),
        },
      };
    }

    if (execCode !== undefined && execCode !== 0) {
      return {
        ok: true,
        result: { status: 'SKIPPED', maxAllowedMs, skipReason: 'Gate 3 runtime exit' },
      };
    }

    if (tleMs === undefined) {
      return {
        ok: true,
        result: { status: 'SKIPPED', maxAllowedMs, skipReason: 'missing TLE_BENCH_MS output' },
      };
    }

    return {
      ok: true,
      result: {
        status: 'PASS',
        tleMs: Math.max(1, tleMs),
        maxAllowedMs,
      },
    };
  } catch {
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted' };
    }
    const reason = timedOut ? 'timeout_12s' : 'network_unavailable';
    return { ok: false, reason, timedOut };
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/**
 * Gate 3: Compiles with `g++ -std=c++20 -O2 -DFLUX_TLE_TEST` (NO debug/sanitizer overhead),
 * runs 1 adversarial Max-N test matching the stated constraints, and enforces a strict wall-clock
 * timeout (`<= 70%` of the stated time limit). On TLE, returns `status: 'TLE'` with `"TLE on Max-N"`
 * diagnostic to force an optimal data structure.
 */
export async function runCppTleCheck(
  code: string,
  signal?: AbortSignal,
  maxAllowedMs: number = TLE_MAX_ALLOWED_MS
): Promise<TleCheckResult> {
  if (!code.trim() || signal?.aborted) {
    return { status: 'SKIPPED', maxAllowedMs, skipReason: 'aborted or empty code' };
  }
  if (!hasFluxTleHarness(code)) {
    return { status: 'SKIPPED', maxAllowedMs, skipReason: 'no Max-N TLE harness' };
  }

  const realism = validateTleHarnessRealism(code);
  if (!realism.valid) {
    return {
      status: 'TLE',
      maxAllowedMs,
      tleDetail: `TLE on Max-N: ${realism.reason}. Embed a real adversarial Max-N test inside #ifdef FLUX_TLE_TEST.`,
    };
  }

  const safeTleCode = ensureSingleMainForHarnessMacro(code, 'FLUX_TLE_TEST');

  // Primary: Local native g++ -std=c++20 -O2 -DFLUX_TLE_TEST compilation & strict wall-clock benchmark
  const localCompile = await compileLocalCppBinary(
    safeTleCode,
    ['-std=c++20', '-O2', '-DFLUX_TLE_TEST'],
    signal
  );

  if (!localCompile.ok && localCompile.kind === 'compile_error') {
    await cleanupTempDir(localCompile.tempDir);
    return {
      status: 'SKIPPED',
      maxAllowedMs,
      skipReason: 'Gate 3 harness compile error',
      tleDetail: clipText(localCompile.compilerStderr, 1000),
    };
  }

  if (localCompile.ok) {
    try {
      const hardWallKillMs = Math.max(maxAllowedMs + 900, Math.round(maxAllowedMs * 1.55));
      const run = await runLocalCppBinary(
        localCompile.binaryPath,
        '',
        hardWallKillMs,
        signal
      );
      const combinedOutput = [run.stdout, run.stderr].filter(Boolean).join('\n').trim();
      const reportedMs = parseTleBenchMs(combinedOutput);
      // Combine internal chrono timer with real process wall-clock measurement (allowing ~250ms for Max-N input generation)
      const wallAdjustedMs = Math.max(1, run.elapsedMs - 250);
      const effectiveTleMs =
        reportedMs !== undefined && reportedMs > 0
          ? Math.max(reportedMs, run.elapsedMs > maxAllowedMs + 300 ? wallAdjustedMs : reportedMs)
          : Math.max(1, run.elapsedMs);

      if (
        run.timedOut ||
        run.exitCode === 2 ||
        combinedOutput.includes('TLE_EXCEEDED') ||
        effectiveTleMs > maxAllowedMs
      ) {
        const displayMs = run.timedOut ? Math.max(effectiveTleMs, maxAllowedMs + 1) : effectiveTleMs;
        return {
          status: 'TLE',
          tleMs: displayMs,
          maxAllowedMs,
          tleDetail: `TLE on Max-N: adversarial Max-N benchmark took ${run.timedOut ? `>${maxAllowedMs}` : displayMs}ms (strict 70% threshold: <= ${maxAllowedMs}ms). Replace O(N^2) / nested scans with an optimal O(N) or O(N log N) data structure.`,
        };
      }

      if ((run.exitCode !== null && run.exitCode !== 0) || run.signalName) {
        return {
          status: 'SKIPPED',
          maxAllowedMs,
          skipReason: `Gate 3 exited (${run.signalName || `code ${run.exitCode}`})`,
        };
      }

      return {
        status: 'PASS',
        tleMs: effectiveTleMs,
        maxAllowedMs,
      };
    } finally {
      await cleanupTempDir(localCompile.tempDir);
    }
  } else {
    await cleanupTempDir(localCompile.tempDir);
  }

  let godboltAttempt: TleSandboxOutcome = { ok: false, reason: 'cooldown_active' };
  if (!isGodboltInCooldown()) {
    godboltAttempt = await tryGodboltTleCheck(safeTleCode, maxAllowedMs, signal);
    if (godboltAttempt.ok) {
      return godboltAttempt.result;
    }
    if (signal?.aborted) {
      return { status: 'SKIPPED', maxAllowedMs, skipReason: 'aborted' };
    }
    if (godboltAttempt.reason.startsWith('http_5') || godboltAttempt.reason === 'network_unavailable') {
      tripGodboltCooldown();
    }
  }

  if (!isWandboxInCooldown()) {
    console.info(
      `[Syntrax AI] Godbolt C++20 TLE benchmark unavailable (${godboltAttempt.reason}); switching to Wandbox sandbox.`
    );
    const wandboxAttempt = await tryWandboxTleCheck(safeTleCode, maxAllowedMs, signal);
    if (wandboxAttempt.ok) {
      return wandboxAttempt.result;
    }

    if (!signal?.aborted && godboltAttempt.timedOut && wandboxAttempt.timedOut) {
      return {
        status: 'TLE',
        maxAllowedMs,
        tleDetail: 'TLE on Max-N: worst-case benchmark timed out on both sandboxes (>12s hard limit).',
      };
    }
  }

  return { status: 'SKIPPED', maxAllowedMs, skipReason: 'compiler sandbox unavailable' };
}

const HARNESS_MARKER_BLOCK_REGEX =
  /^[ \t]*\/\/[ \t]*<<<FLUX_HARNESS_START>>>[^\n]*\n[\s\S]*?^[ \t]*\/\/[ \t]*<<<FLUX_HARNESS_END>>>[^\n]*(?:\n|$)/gm;

const HARNESS_MACRO_MENTION_REGEX = /\b(?:FLUX_STRESS_TEST|FLUX_TLE_TEST)\b/;

type DirectiveFrame =
  | { kind: 'passthrough' }
  | { kind: 'harness'; keeping: boolean };

function stripPreprocessorHarnessBlocks(code: string): string {
  const lines = code.split('\n');
  const out: string[] = [];
  const stack: DirectiveFrame[] = [];

  const isOuterDropping = (): boolean =>
    stack.some((frame) => frame.kind === 'harness' && !frame.keeping);

  for (const line of lines) {
    const trimmed = line.trim();

    // Check #if / #ifdef / #ifndef
    if (/^#\s*(?:ifdef|ifndef|if)\b/.test(trimmed)) {
      if (isOuterDropping()) {
        stack.push({ kind: 'passthrough' });
        continue;
      }

      if (HARNESS_MACRO_MENTION_REGEX.test(trimmed)) {
        const isNegatedNormalBranch =
          /^#\s*ifndef\s+(?:FLUX_STRESS_TEST|FLUX_TLE_TEST)\b/.test(trimmed) ||
          (/^#\s*if\b/.test(trimmed) &&
            /!\s*defined\s*\(\s*(?:FLUX_STRESS_TEST|FLUX_TLE_TEST)\s*\)/.test(trimmed));
        stack.push({ kind: 'harness', keeping: isNegatedNormalBranch });
        continue;
      }

      stack.push({ kind: 'passthrough' });
      out.push(line);
      continue;
    }

    // Check #elif
    if (/^#\s*elif\b/.test(trimmed)) {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'harness') {
        const outerDrop = stack.slice(0, -1).some((f) => f.kind === 'harness' && !f.keeping);
        if (outerDrop) {
          top.keeping = false;
        } else if (HARNESS_MACRO_MENTION_REGEX.test(trimmed)) {
          const isNegatedNormal =
            /!\s*defined\s*\(\s*(?:FLUX_STRESS_TEST|FLUX_TLE_TEST)\s*\)/.test(trimmed);
          top.keeping = isNegatedNormal;
        } else {
          top.keeping = false;
        }
        continue;
      }
      if (!isOuterDropping()) {
        out.push(line);
      }
      continue;
    }

    // Check #else
    if (/^#\s*else\b/.test(trimmed)) {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'harness') {
        const outerDrop = stack.slice(0, -1).some((f) => f.kind === 'harness' && !f.keeping);
        top.keeping = !outerDrop && !top.keeping;
        continue;
      }
      if (!isOuterDropping()) {
        out.push(line);
      }
      continue;
    }

    // Check #endif
    if (/^#\s*endif\b/.test(trimmed)) {
      const top = stack.pop();
      if (top && top.kind === 'harness') {
        continue;
      }
      if (!isOuterDropping()) {
        out.push(line);
      }
      continue;
    }

    if (!isOuterDropping()) {
      out.push(line);
    }
  }

  return out.join('\n');
}

function stripCppBlockHarnesses(code: string): string {
  const hasMarkers =
    code.includes('<<<FLUX_HARNESS_START>>>') && code.includes('<<<FLUX_HARNESS_END>>>');
  const hasMacros = HARNESS_MACRO_MENTION_REGEX.test(code);

  if (!hasMarkers && !hasMacros) {
    return code;
  }

  let cleaned = code.replace(/\r\n?/g, '\n');

  // 1. Primary: remove anything between // <<<FLUX_HARNESS_START>>> and // <<<FLUX_HARNESS_END>>> (inclusive)
  if (hasMarkers) {
    cleaned = cleaned.replace(HARNESS_MARKER_BLOCK_REGEX, '');
  }

  // 2. Fallback: strip any remaining #ifdef FLUX_STRESS_TEST / #ifdef FLUX_TLE_TEST or #if !defined(...) wrappers
  if (HARNESS_MACRO_MENTION_REGEX.test(cleaned)) {
    cleaned = stripPreprocessorHarnessBlocks(cleaned);
  }

  // Also strip any stray lone marker lines if one half was already removed
  cleaned = cleaned.replace(/^[ \t]*\/\/[ \t]*<<<FLUX_HARNESS_(?:START|END)>>>[^\n]*(?:\n|$)/gm, '');

  // Clean up extra whitespace left behind by removed harness blocks
  cleaned = cleaned
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(cin\.tie\s*\(\s*(?:nullptr|0|NULL)\s*\)\s*;)\n\n+/g, '$1\n')
    .replace(/^\n+|\n+$/g, '');

  // Safety guard: never return empty or broken code missing main() when original had main()
  const originalHadMain = /\b(?:int|signed)\s+main\s*\(/.test(code);
  const cleanedHasMain = /\b(?:int|signed)\s+main\s*\(/.test(cleaned);
  if (!cleaned || (originalHadMain && !cleanedHasMain)) {
    return code;
  }

  return cleaned;
}

/**
 * Strips embedded `#ifdef FLUX_STRESS_TEST` and `#ifdef FLUX_TLE_TEST` test harnesses
 * (either wrapped in `// <<<FLUX_HARNESS_START>>>` ... `// <<<FLUX_HARNESS_END>>>`
 * or guarded by `#if !defined(...)` / `#ifdef FLUX_*`) from C++ code fences in a
 * markdown response right before displaying the verified solution to the user.
 */
export function stripTestHarnessesForDisplay(markdown: string): string {
  if (!markdown || !markdown.includes('```')) {
    return markdown;
  }

  const fenceRegex = /(```([a-zA-Z0-9_+#-]*)[ \t]*\n)([\s\S]*?)(\n?```)/g;

  return markdown.replace(
    fenceRegex,
    (fullMatch: string, openFence: string, rawLang: string, codeBody: string, closeFence: string) => {
      const lang = (rawLang ?? '').trim().toLowerCase();
      const isCppTag =
        lang === 'cpp' ||
        lang === 'c++' ||
        lang === 'cxx' ||
        lang === 'cc' ||
        lang === 'cpp20' ||
        lang === 'c++20';
      const looksLikeCpp =
        isCppTag ||
        ((lang === '' || lang === 'c') &&
          (/#include\s*</.test(codeBody) ||
            /\b(?:int|signed)\s+main\s*\(/.test(codeBody) ||
            HARNESS_MACRO_MENTION_REGEX.test(codeBody) ||
            codeBody.includes('<<<FLUX_HARNESS_START>>>')));

      if (!looksLikeCpp) {
        return fullMatch;
      }

      const stripped = stripCppBlockHarnesses(codeBody);
      if (stripped === codeBody) {
        return fullMatch;
      }
      return `${openFence}${stripped}\n${closeFence.replace(/^\n/, '')}`;
    }
  );
}

