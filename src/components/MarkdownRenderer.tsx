import {
  Fragment,
  cloneElement,
  isValidElement,
  memo,
  useMemo,
  useState,
  type ClipboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Check, Copy } from 'lucide-react';
import 'katex/dist/katex.min.css';
import { Highlight, themes } from 'prism-react-renderer';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { useTheme } from './ThemeContext';

interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
}

const BANGLA_REGEX = /[\u0980-\u09FF]/;
const TABLE_BREAK_TOKEN = '\uE000FLUX_BR\uE000';
const BR_TAG_REGEX = /<br\s*\/?>/gi;
const TABLE_SEPARATOR_REGEX = /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;

function isSafeHttpUrl(href: string | undefined): boolean {
  if (!href) {
    return false;
  }
  try {
    const parsed = new URL(href, 'https://example.com');
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Extracts the raw text inside an unclosed trailing fenced code block (if any)
 * while streaming so open code blocks can render with zero-lag monospace styling
 * until the fence closes or streaming completes.
 */
function extractOpenFencedCode(raw: string): string | null {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;
  let openStartLine = -1;

  for (let idx = 0; idx < lines.length; idx++) {
    const trimmedStart = lines[idx].trimStart();
    if (!activeFenceChar) {
      const openMatch = /^(`{3,}|~{3,})/.exec(trimmedStart);
      if (openMatch) {
        activeFenceChar = openMatch[1][0] as '`' | '~';
        activeFenceLen = openMatch[1].length;
        openStartLine = idx + 1;
      }
    } else {
      const closeRegex = new RegExp(`^${activeFenceChar}{${activeFenceLen},}[ \\t]*$`);
      if (closeRegex.test(trimmedStart)) {
        activeFenceChar = null;
        activeFenceLen = 0;
        openStartLine = -1;
      }
    }
  }

  if (activeFenceChar && openStartLine >= 0) {
    return lines.slice(openStartLine).join('\n').replace(/\n$/, '');
  }
  return null;
}

const LATEX_MATH_ENVIRONMENTS = [
  'aligned',
  'align',
  'align\\*',
  'cases',
  'gathered',
  'matrix',
  'pmatrix',
  'bmatrix',
  'vmatrix',
  'Bmatrix',
  'Vmatrix',
  'array',
] as const;

const ENV_PATTERN = LATEX_MATH_ENVIRONMENTS.join('|');
const BEGIN_ENV_START_REGEX = new RegExp(`^\\\\begin\\{(${ENV_PATTERN})\\}`);
const END_ENV_LINE_REGEX = new RegExp(`\\\\end\\{(${ENV_PATTERN})\\}\\s*$`);

/**
 * Normalizes Unicode non-breaking hyphens (\u2011), soft hyphens (\u00AD),
 * Unicode hyphens (\u2010), figure dashes (\u2012), en-dashes (\u2013), and minus
 * signs (\u2212) inside math expressions to standard ASCII hyphens `-`.
 */
function normalizeMathHyphensAndDashes(mathText: string): string {
  return mathText.replace(/[\u00AD\u2010\u2011\u2012\u2013\u2212]/g, '-');
}

const BARE_MATH_FUNCTIONS = new Set([
  'mod',
  'div',
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'log',
  'ln',
  'lg',
  'exp',
  'min',
  'max',
  'gcd',
  'lcm',
  'lim',
  'sup',
  'inf',
  'det',
  'dim',
  'ker',
  'deg',
  'arg',
  'sgn',
  'mex',
  'xor',
]);

/**
 * Determines whether a `$` immediately followed by a digit (`$<number>...$`)
 * is a genuine inline LaTeX math expression (such as `$2^n$`, `$10^{18}$`, `$0 \le x \le 1$`)
 * rather than a currency dollar amount (such as `$5-$10`, `$0.05`, `$100 per month`).
 */
function isGenuineNumericInlineMath(inner: string, charAfterClosingDollar: string): boolean {
  // If the closing `$` is immediately followed by a digit (e.g., `$5-$10` or `$0.05 to $0.10`),
  // that second `$` is actually the start of another currency amount, not a closing math delimiter.
  if (charAfterClosingDollar >= '0' && charAfterClosingDollar <= '9') {
    return false;
  }

  // Inline math cannot cross Markdown table column pipes (` | `)
  if (/\s\|\s/.test(inner)) {
    return false;
  }

  const match = /^\d+(?:,\d{3})*(?:\.\d+)?([\s\S]*)$/.exec(inner);
  if (!match) {
    return true;
  }

  const rest = match[1];
  // Currency suffixes like `$100k`, `$5M`, `$20B`, `$10/mo`, `$0.05/1K`
  if (/^(?:[kKmMbBtT]\b|\s*\/[a-zA-Z]{2,})/.test(rest)) {
    return false;
  }

  // If `rest` starts with whitespace (or punctuation) followed by a multi-letter word
  // that is NOT a backslashed LaTeX command and NOT a standard bare math function, it is prose following a currency value.
  const leadingWordMatch = /^(?:[,.;:!?)}\]]?\s+)([a-zA-Z]{2,})\b/.exec(rest);
  if (leadingWordMatch && !BARE_MATH_FUNCTIONS.has(leadingWordMatch[1].toLowerCase())) {
    return false;
  }

  // Also check if `rest` contains multiple consecutive plain English words (not preceded by `\`)
  const withoutLatexCommands = rest.replace(/\\[a-zA-Z]+/g, '');
  if (/\b[a-zA-Z]{2,}\s+[a-zA-Z]{2,}\b/.test(withoutLatexCommands)) {
    return false;
  }

  return true;
}

/**
 * Escapes currency dollar amounts (e.g. `$5-$10`, `$5–$10`, `$0.05`, `$1,200`, `$50/mo`)
 * as `\$` so `remark-math` does not parse them as inline LaTeX math, while normalizing
 * en-dashes and Unicode hyphens inside genuine `$...$` inline math to ASCII `-`.
 */
function sanitizeCurrencyAndInlineMathInLine(line: string): string {
  if (!line.includes('$')) {
    return line;
  }

  // First handle explicit currency ranges/pairs: `$5-$10`, `$5–$10`, `$0.05 - $0.15`, `$5 to $10`, `$5/$10`
  let processed = line.replace(
    /(?<!\\|\$)\$(\d[\d,]*(?:\.\d+)?[kKmMbBtT]?)(\s*(?:[-–—/]|to\b|and\b|or\b)\s*)\$(\d[\d,]*(?:\.\d+)?[kKmMbBtT]?)/gi,
    '\\$$1$2\\$$3'
  );

  let out = '';
  let i = 0;

  while (i < processed.length) {
    const ch = processed[i];

    // Preserve already-escaped `\$`
    if (ch === '\\' && i + 1 < processed.length && processed[i + 1] === '$') {
      out += '\\$';
      i += 2;
      continue;
    }

    // Normalize math dashes inside single-line `$$...$$` blocks and preserve multi-line `$$` markers
    if (ch === '$' && i + 1 < processed.length && processed[i + 1] === '$') {
      const closeDouble = processed.indexOf('$$', i + 2);
      if (closeDouble !== -1) {
        const innerDouble = processed.slice(i + 2, closeDouble);
        out += `$$${normalizeMathHyphensAndDashes(innerDouble)}$$`;
        i = closeDouble + 2;
        continue;
      }
      out += '$$';
      i += 2;
      continue;
    }

    if (ch === '$') {
      const nextChar = processed[i + 1] ?? '';
      const startsWithDigit = nextChar >= '0' && nextChar <= '9';

      // Find the next unescaped single `$` on this line
      let closeIdx = -1;
      let scan = i + 1;
      while (scan < processed.length) {
        if (processed[scan] === '\\' && scan + 1 < processed.length) {
          scan += 2;
          continue;
        }
        if (processed[scan] === '$') {
          if (scan + 1 < processed.length && processed[scan + 1] === '$') {
            scan += 2;
            continue;
          }
          closeIdx = scan;
          break;
        }
        scan++;
      }

      if (startsWithDigit) {
        if (closeIdx === -1) {
          // Unpaired `$<number>` on this line -> currency dollar amount (e.g. `$0.05`)
          out += '\\$';
          i += 1;
          continue;
        }

        const inner = processed.slice(i + 1, closeIdx);
        const charAfterClose = processed[closeIdx + 1] ?? '';

        if (!isGenuineNumericInlineMath(inner, charAfterClose)) {
          // Currency dollar amount -> escape this `$` and continue scanning
          out += '\\$';
          i += 1;
          continue;
        }

        // Genuine numeric inline math (`$2^n$`, `$0 \le x \le 1$`, etc.) -> normalize math dashes inside
        out += `$${normalizeMathHyphensAndDashes(inner)}$`;
        i = closeIdx + 1;
        continue;
      }

      if (closeIdx !== -1) {
        const inner = processed.slice(i + 1, closeIdx);
        // Non-numeric inline math (`$a - b$`, `$x_1$`, etc.) -> normalize en-dashes & Unicode hyphens inside
        out += `$${normalizeMathHyphensAndDashes(inner)}$`;
        i = closeIdx + 1;
        continue;
      }
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Repairs unmatched \begin{env} / \end{env} pairs inside a display math block
 * so malformed aligned/cases/matrix blocks render cleanly instead of failing KaTeX.
 */
function repairMathBlockEnvironments(rawBody: string): string {
  let body = normalizeMathHyphensAndDashes(rawBody).trim();
  if (!body) {
    return body;
  }

  const tokenRegex = new RegExp(`\\\\(begin|end)\\{(${ENV_PATTERN})\\}`, 'g');
  const openStack: string[] = [];
  const missingOpens: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(body)) !== null) {
    const kind = match[1];
    const env = match[2];
    if (kind === 'begin') {
      openStack.push(env);
    } else {
      const lastIdx = openStack.lastIndexOf(env);
      if (lastIdx !== -1) {
        openStack.splice(lastIdx, 1);
      } else {
        missingOpens.push(env);
      }
    }
  }

  for (let i = missingOpens.length - 1; i >= 0; i--) {
    body = `\\begin{${missingOpens[i]}}\n${body}`;
  }

  for (let i = openStack.length - 1; i >= 0; i--) {
    body = `${body}\n\\end{${openStack[i]}}`;
  }

  return body;
}

function isMarkdownStructuralBoundary(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^#{1,6}\s+\S/.test(trimmed)) return true;
  if (/^(?:---+|\*\*\*+|___+)\s*$/.test(trimmed)) return true;
  if (/^>\s*#{1,6}\s+/.test(trimmed)) return true;
  return false;
}

/**
 * Repairs display math (`$$`) boundaries, list-prefix `$$`, orphan `\end{aligned}`,
 * unclosed `\begin{aligned}`, and unclosed `$$` blocks before headings/dividers.
 * Inline code spans are protected with placeholders so backticked code is never touched.
 */
function sanitizeDisplayMathInProseBlock(block: string): string {
  if (
    !block.includes('$$') &&
    !block.includes('\\begin{') &&
    !block.includes('\\end{')
  ) {
    return block;
  }

  const inlineCodes: string[] = [];
  let text = block.replace(/(`+)([^`\n]+?)\1/g, (m) => {
    const token = `@@FLUX_IC_${inlineCodes.length}@@`;
    inlineCodes.push(m);
    return token;
  });

  // 1. Split raw `$$...$$` or `$$` off numbered/bulleted list prefixes (`1. $$x=5$$`)
  text = text.replace(
    /^([ \t]*(?:\d+[.)]|[-*+])[ \t]+)\$\$([^\n]*?)\$\$[ \t]*$/gm,
    (_m, prefix: string, inner: string) => {
      const repaired = repairMathBlockEnvironments(inner);
      return `${prefix.trimEnd()}\n\n$$\n${repaired}\n$$\n`;
    }
  );
  text = text.replace(
    /^([ \t]*(?:\d+[.)]|[-*+])[ \t]+)\$\$[ \t]*$/gm,
    (_m, prefix: string) => `${prefix.trimEnd()}\n\n$$`
  );

  // 2. Isolate single-line `prose $$ math $$ prose` onto clean display math blocks
  text = text.replace(
    /^([^\n]*?\S)[ \t]*\$\$([^\n]+?)\$\$[ \t]*([^\n]*)$/gm,
    (_m, before: string, inner: string, after: string) => {
      const repaired = repairMathBlockEnvironments(inner);
      const tail = after.trim().length > 0 ? `\n\n${after.trim()}` : '';
      return `${before.trimEnd()}\n\n$$\n${repaired}\n$$${tail}\n`;
    }
  );

  const lines = text.split('\n');
  const outLines: string[] = [];
  let inDisplayMath = false;
  let openedFromBareEnv = false;
  let mathBuffer: string[] = [];

  const flushDisplayMath = () => {
    const repaired = repairMathBlockEnvironments(mathBuffer.join('\n'));
    mathBuffer = [];
    inDisplayMath = false;
    openedFromBareEnv = false;
    if (!repaired) {
      return;
    }
    if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== '') {
      outLines.push('');
    }
    outLines.push('$$');
    outLines.push(repaired);
    outLines.push('$$');
    outLines.push('');
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!inDisplayMath) {
      // Single-line `$$ ... $$`
      const singleLineMatch = trimmed.match(/^\$\$(.+)\$\$$/);
      if (singleLineMatch) {
        mathBuffer = [singleLineMatch[1]];
        flushDisplayMath();
        continue;
      }

      // Opening `$$` or `$$ expr`
      if (trimmed === '$$' || trimmed.startsWith('$$')) {
        const after = trimmed.slice(2).trim();
        if (after.endsWith('$$') && after.length >= 2) {
          mathBuffer = [after.slice(0, -2)];
          flushDisplayMath();
        } else {
          inDisplayMath = true;
          openedFromBareEnv = false;
          mathBuffer = after ? [after] : [];
        }
        continue;
      }

      // Stray `\begin{aligned|cases|matrix...}` outside `$$`
      if (BEGIN_ENV_START_REGEX.test(trimmed)) {
        inDisplayMath = true;
        openedFromBareEnv = true;
        mathBuffer = [trimmed];
        if (END_ENV_LINE_REGEX.test(trimmed)) {
          flushDisplayMath();
        }
        continue;
      }

      // Orphan `\end{aligned}` without preceding `$$` or `\begin{aligned}`
      if (END_ENV_LINE_REGEX.test(trimmed)) {
        const collected: string[] = [];
        while (outLines.length > 0) {
          const prev = outLines[outLines.length - 1];
          const prevTrim = prev.trim();
          if (
            !prevTrim ||
            isMarkdownStructuralBoundary(prev) ||
            prevTrim === '$$' ||
            /^[A-Z][a-z]+\s+[a-z]+\s+[a-z]+.*[.!?]$/.test(prevTrim)
          ) {
            break;
          }
          if (/[=&\\^_{}]|\\frac|\\sum|\\int|\\cdot|\\times|\\\\/.test(prevTrim)) {
            collected.unshift(outLines.pop()!);
          } else {
            break;
          }
        }
        collected.push(trimmed);
        mathBuffer = collected;
        flushDisplayMath();
        continue;
      }

      outLines.push(line);
    } else {
      // Closing `$$`
      if (trimmed === '$$') {
        flushDisplayMath();
        continue;
      }
      if (trimmed.endsWith('$$') && !trimmed.startsWith('$$')) {
        const beforeClose = trimmed.slice(0, -2).trim();
        if (beforeClose) {
          mathBuffer.push(beforeClose);
        }
        flushDisplayMath();
        continue;
      }

      // Never allow an unclosed `$$` to swallow Markdown headings (`###`) or dividers (`---`)
      if (isMarkdownStructuralBoundary(line)) {
        flushDisplayMath();
        outLines.push(line);
        continue;
      }

      // Guard against unclosed `$$` swallowing a blank line followed by normal prose/list text
      if (trimmed === '' && i + 1 < lines.length) {
        const nextTrim = lines[i + 1].trim();
        const nextLooksLikeProse =
          nextTrim.length > 0 &&
          !nextTrim.startsWith('$$') &&
          !nextTrim.startsWith('\\') &&
          !/[=&\\^_{}]/.test(nextTrim) &&
          (/^(?:\d+[.)]|[-*+])\s+[A-Za-z]/.test(nextTrim) ||
            /^\*\*[A-Za-z]/.test(nextTrim) ||
            /^[A-Z][a-z]+(?:\s+[a-zA-Z0-9,()-]+){3,}/.test(nextTrim));
        if (nextLooksLikeProse) {
          flushDisplayMath();
          continue;
        }
      }

      mathBuffer.push(line);

      if (openedFromBareEnv && END_ENV_LINE_REGEX.test(trimmed)) {
        flushDisplayMath();
      }
    }
  }

  if (inDisplayMath) {
    flushDisplayMath();
  }

  let out = outLines.join('\n').replace(/\n{3,}/g, '\n\n');
  out = out.replace(/@@FLUX_IC_(\d+)@@/g, (_m, idxStr: string) => {
    const idx = Number.parseInt(idxStr, 10);
    return inlineCodes[idx] ?? '';
  });
  return out;
}

function transformProseSegment(segment: string, isTableLine: boolean): string {
  // Replace Unicode non-breaking hyphens (\u2011), soft hyphens (\u00AD), and Unicode hyphens (\u2010) with ASCII '-'
  let out = segment.replace(/[\u00AD\u2010\u2011]/g, '-');

  out = out.replace(/\\\[([\s\S]*?)\\\]/g, (_match, inner: string) => {
    const repaired = repairMathBlockEnvironments(inner);
    if (!repaired) {
      return '';
    }
    return isTableLine ? `$$${repaired}$$` : `\n\n$$\n${repaired}\n$$\n\n`;
  });

  out = out.replace(/\\\(([\s\S]*?)\\\)/g, (_match, inner: string) => {
    const trimmed = normalizeMathHyphensAndDashes(inner).trim();
    if (!trimmed) {
      return '';
    }
    return `$${trimmed}$`;
  });

  // Escape currency dollar amounts ($5-$10, $0.05) and normalize en-dashes inside inline math ($...$)
  out = out
    .split('\n')
    .map((line) => sanitizeCurrencyAndInlineMathInLine(line))
    .join('\n');

  if (BR_TAG_REGEX.test(out)) {
    BR_TAG_REGEX.lastIndex = 0;
    out = out.replace(BR_TAG_REGEX, isTableLine ? TABLE_BREAK_TOKEN : '  \n');
  }

  return out;
}

function transformNonFencedLine(line: string, isTableLine: boolean): string {
  let result = '';
  let proseStart = 0;
  let i = 0;

  while (i < line.length) {
    if (line[i] === '`') {
      let tickCount = 0;
      while (i + tickCount < line.length && line[i + tickCount] === '`') {
        tickCount++;
      }
      const closeIndex = line.indexOf('`'.repeat(tickCount), i + tickCount);
      if (closeIndex !== -1) {
        if (i > proseStart) {
          result += transformProseSegment(line.slice(proseStart, i), isTableLine);
        }
        const codeEnd = closeIndex + tickCount;
        result += line.slice(i, codeEnd);
        i = codeEnd;
        proseStart = codeEnd;
        continue;
      }
      if (i > proseStart) {
        result += transformProseSegment(line.slice(proseStart, i), isTableLine);
      }
      result += line.slice(i);
      return result;
    }
    i++;
  }

  if (proseStart < line.length) {
    result += transformProseSegment(line.slice(proseStart), isTableLine);
  }
  return result;
}

export function preprocessMarkdown(raw: string): string {
  if (!raw) {
    return '';
  }

  const lines = raw
    .replace(/\r\n/g, '\n')
    .replace(/[\u00AD\u2010\u2011]/g, '-')
    .split('\n');
  const inFence = new Array<boolean>(lines.length).fill(false);

  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const trimmedStart = lines[idx].trimStart();
    if (!activeFenceChar) {
      const openMatch = /^(`{3,}|~{3,})/.exec(trimmedStart);
      if (openMatch) {
        activeFenceChar = openMatch[1][0] as '`' | '~';
        activeFenceLen = openMatch[1].length;
        inFence[idx] = true;
      }
    } else {
      inFence[idx] = true;
      const closeRegex = new RegExp(`^${activeFenceChar}{${activeFenceLen},}[ \\t]*$`);
      if (closeRegex.test(trimmedStart)) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
    }
  }

  const isTableLine = new Array<boolean>(lines.length).fill(false);
  let idx = 0;
  while (idx < lines.length) {
    if (!inFence[idx] && lines[idx].includes('|')) {
      const start = idx;
      let hasSeparator = false;
      while (idx < lines.length && !inFence[idx] && lines[idx].includes('|')) {
        if (TABLE_SEPARATOR_REGEX.test(lines[idx])) {
          hasSeparator = true;
        }
        idx++;
      }
      if (hasSeparator && idx - start >= 2) {
        for (let k = start; k < idx; k++) {
          isTableLine[k] = true;
        }
      }
    } else {
      idx++;
    }
  }

  const outputLines: string[] = [];
  let cursor = 0;

  while (cursor < lines.length) {
    if (inFence[cursor]) {
      outputLines.push(lines[cursor]);
      cursor++;
      continue;
    }

    if (isTableLine[cursor]) {
      outputLines.push(transformNonFencedLine(lines[cursor], true));
      cursor++;
      continue;
    }

    const chunkStart = cursor;
    while (cursor < lines.length && !inFence[cursor] && !isTableLine[cursor]) {
      cursor++;
    }

    const proseBlock = lines.slice(chunkStart, cursor).join('\n');
    let transformedBlock = '';
    let blockPos = 0;
    let scan = 0;

    while (scan < proseBlock.length) {
      if (proseBlock[scan] === '`') {
        let tickCount = 0;
        while (scan + tickCount < proseBlock.length && proseBlock[scan + tickCount] === '`') {
          tickCount++;
        }
        const closeIdx = proseBlock.indexOf('`'.repeat(tickCount), scan + tickCount);
        if (closeIdx !== -1) {
          if (scan > blockPos) {
            transformedBlock += transformProseSegment(proseBlock.slice(blockPos, scan), false);
          }
          const codeEnd = closeIdx + tickCount;
          transformedBlock += proseBlock.slice(scan, codeEnd);
          scan = codeEnd;
          blockPos = codeEnd;
          continue;
        }
        if (scan > blockPos) {
          transformedBlock += transformProseSegment(proseBlock.slice(blockPos, scan), false);
        }
        transformedBlock += proseBlock.slice(scan);
        blockPos = proseBlock.length;
        break;
      }
      scan++;
    }

    if (blockPos < proseBlock.length) {
      transformedBlock += transformProseSegment(proseBlock.slice(blockPos), false);
    }

    outputLines.push(sanitizeDisplayMathInProseBlock(transformedBlock));
  }

  return outputLines.join('\n');
}

const PDF_CITATION_REGEX = /(\[[^\[\]\n]{2,80},\s*p{1,2}\.\s*\d+(?:\s*[-–]\s*\d+)?\])/gi;

function decoratePdfCitations(node: ReactNode, keyPrefix = 'cit'): ReactNode {
  if (typeof node === 'string') {
    if (!node.includes('[') || !PDF_CITATION_REGEX.test(node)) {
      PDF_CITATION_REGEX.lastIndex = 0;
      return node;
    }
    PDF_CITATION_REGEX.lastIndex = 0;
    const parts = node.split(PDF_CITATION_REGEX);
    return (
      <>
        {parts.map((part, idx) => {
          if (!part) return null;
          if (idx % 2 === 1) {
            return (
              <span
                key={`${keyPrefix}-${idx}`}
                className="flux-citation-pill"
                title={`Book citation ${part}`}
              >
                {part}
              </span>
            );
          }
          return <Fragment key={`${keyPrefix}-${idx}`}>{part}</Fragment>;
        })}
      </>
    );
  }

  if (Array.isArray(node)) {
    return node.map((child, idx) => (
      <Fragment key={`${keyPrefix}-arr-${idx}`}>
        {decoratePdfCitations(child, `${keyPrefix}-${idx}`)}
      </Fragment>
    ));
  }

  if (isValidElement<{ children?: ReactNode }>(node)) {
    // Do not touch code blocks, inline code, links, or KaTeX math spans
    const tagType = typeof node.type === 'string' ? node.type : '';
    if (tagType === 'code' || tagType === 'pre' || tagType === 'a' || tagType === 'svg') {
      return node;
    }
    if (node.props.children !== undefined) {
      return cloneElement(
        node as ReactElement<{ children?: ReactNode }>,
        undefined,
        decoratePdfCitations(node.props.children, `${keyPrefix}-el`)
      );
    }
  }

  return node;
}

function renderWithTableBreaks(node: ReactNode, keyPrefix = 'tb'): ReactNode {
  if (typeof node === 'string') {
    if (!node.includes(TABLE_BREAK_TOKEN)) {
      return decoratePdfCitations(node, keyPrefix);
    }
    const parts = node.split(TABLE_BREAK_TOKEN);
    return (
      <>
        {parts.map((part, index) => (
          <Fragment key={`${keyPrefix}-${index}`}>
            {index > 0 && <br />}
            {decoratePdfCitations(part, `${keyPrefix}-${index}`)}
          </Fragment>
        ))}
      </>
    );
  }

  if (Array.isArray(node)) {
    return node.map((child, index) => (
      <Fragment key={`${keyPrefix}-arr-${index}`}>
        {renderWithTableBreaks(child, `${keyPrefix}-${index}`)}
      </Fragment>
    ));
  }

  if (isValidElement<{ children?: ReactNode }>(node) && node.props.children !== undefined) {
    return cloneElement(
      node as ReactElement<{ children?: ReactNode }>,
      undefined,
      renderWithTableBreaks(node.props.children, `${keyPrefix}-el`)
    );
  }

  return node;
}

const CodeBlock = memo(function CodeBlock({
  language,
  code,
  lightweight,
}: {
  language: string;
  code: string;
  lightweight?: boolean;
}) {
  const { theme } = useTheme();
  const [copied, setCopied] = useState(false);

  const normalizedLang = language.toLowerCase().trim() || 'text';
  const prismTheme = theme === 'dark' ? themes.nightOwl : themes.github;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard permission denials cleanly.
    }
  }

  return (
    <div className="flux-code-block my-3.5 max-w-full min-w-0 rounded-2xl overflow-hidden border border-[var(--flux-border)] dark:border-cyan-400/20 bg-[var(--flux-surface-solid)] dark:bg-[#070c18] shadow-sm">
      <div className="relative flex items-center justify-between gap-3 px-4 py-2 border-b border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/75 dark:bg-[#0b1326]">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-cyan-400/50 to-violet-500/45"
        />
        <div className="inline-flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className="w-1.5 h-1.5 rounded-full bg-cyan-500 dark:bg-cyan-400 shadow-[0_0_8px_rgba(0,240,255,0.75)] shrink-0"
          />
          <span className="text-[11px] font-mono font-semibold text-[var(--flux-accent-ink)] uppercase tracking-wider truncate">
            {normalizedLang}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className={`flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border flux-focus-ring cursor-pointer ${
            copied
              ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shadow-[0_0_16px_-3px_rgba(16,185,129,0.7)]'
              : 'border-transparent text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface)] hover:border-[var(--flux-border)]'
          }`}
        >
          {copied ? (
            <>
              <span className="flux-check-burst" aria-hidden="true">
                <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
              </span>
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>

      {lightweight ? (
        <pre className="p-3.5 sm:p-4 max-w-full overflow-x-auto text-[13px] leading-relaxed font-mono m-0 text-[var(--flux-ink-primary)] whitespace-pre">
          <code>{code}</code>
        </pre>
      ) : (
        <Highlight theme={prismTheme} code={code} language={normalizedLang}>
          {({ className, style, tokens, getLineProps, getTokenProps }) => (
            <pre
              className={`${className} p-3.5 sm:p-4 max-w-full overflow-x-auto text-[13px] leading-relaxed font-mono m-0`}
              style={{
                ...style,
                backgroundColor: 'transparent',
              }}
            >
              {tokens.map((line, i) => (
                <div key={i} {...getLineProps({ line })}>
                  {line.map((token, key) => (
                    <span key={key} {...getTokenProps({ token })} />
                  ))}
                </div>
              ))}
            </pre>
          )}
        </Highlight>
      )}
    </div>
  );
});

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  isStreaming = false,
}: MarkdownRendererProps) {
  const hasBangla = BANGLA_REGEX.test(content);
  const normalizedContent = useMemo(() => preprocessMarkdown(content), [content]);
  const activeOpenFenceCode = useMemo(
    () => (isStreaming ? extractOpenFencedCode(normalizedContent) : null),
    [isStreaming, normalizedContent]
  );

  function handleSelectionCopy(event: ClipboardEvent<HTMLDivElement>) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return;
    }
    const fragment = selection.getRangeAt(0).cloneContents();
    // Only intercept when rendered KaTeX math is inside the user's selection
    // so browsers never duplicate hidden .katex-mathml + visual .katex-html text.
    const mathmlNodes = fragment.querySelectorAll('.katex-mathml');
    if (mathmlNodes.length === 0) {
      return;
    }
    mathmlNodes.forEach((node) => node.remove());
    const temp = document.createElement('div');
    temp.appendChild(fragment);
    const cleanText = (temp.textContent ?? '').replace(/\u00a0/g, ' ');
    if (cleanText.length > 0 && event.clipboardData) {
      event.preventDefault();
      event.clipboardData.setData('text/plain', cleanText);
    }
  }

  return (
    <div
      lang={hasBangla ? 'bn' : undefined}
      onCopy={handleSelectionCopy}
      className={`flux-markdown-content min-w-0 max-w-full overflow-x-visible text-sm sm:text-[15px] text-[var(--flux-ink-primary)] break-words space-y-3 [&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto ${
        hasBangla ? 'font-bangla leading-[1.75]' : 'leading-[1.68]'
      }`}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { strict: false, throwOnError: false }]]}
        components={{
          h1: ({ children }: { children?: ReactNode }) => (
            <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-[var(--flux-ink-primary)] pt-2">
              {children}
            </h1>
          ),
          h2: ({ children }: { children?: ReactNode }) => (
            <h2 className="text-base sm:text-lg font-semibold tracking-tight text-[var(--flux-ink-primary)] pt-2">
              {children}
            </h2>
          ),
          h3: ({ children }: { children?: ReactNode }) => (
            <h3 className="text-sm sm:text-base font-semibold text-[var(--flux-ink-primary)] pt-1.5">
              {children}
            </h3>
          ),
          p: ({ children }: { children?: ReactNode }) => (
            <p className="text-[var(--flux-ink-primary)]">{decoratePdfCitations(children, 'p')}</p>
          ),
          ul: ({ children }: { children?: ReactNode }) => (
            <ul className="list-disc list-outside pl-6 [&_ul]:pl-7 [&_ol]:pl-7 space-y-1.5 overflow-visible text-[var(--flux-ink-primary)]">
              {children}
            </ul>
          ),
          ol: ({ children }: { children?: ReactNode }) => (
            <ol className="list-decimal list-outside pl-9 [&_ol]:pl-7 [&_ul]:pl-7 space-y-1.5 tabular-nums overflow-visible text-[var(--flux-ink-primary)]">
              {children}
            </ol>
          ),
          li: ({ children }: { children?: ReactNode }) => (
            <li className={`overflow-visible ${hasBangla ? 'leading-[1.75]' : 'leading-relaxed'}`}>
              {decoratePdfCitations(children, 'li')}
            </li>
          ),
          blockquote: ({ children }: { children?: ReactNode }) => (
            <blockquote className="px-4 py-2.5 rounded-xl bg-[var(--flux-surface-muted)]/70 border border-[var(--flux-border)] text-[var(--flux-ink-secondary)]">
              {decoratePdfCitations(children, 'bq')}
            </blockquote>
          ),
          hr: () => <hr className="border-[var(--flux-border)] my-4" />,
          a: ({ href, children }: { href?: string; children?: ReactNode }) => {
            if (!isSafeHttpUrl(href)) {
              return <span className="underline">{children}</span>;
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-[var(--flux-accent-border)] underline-offset-2 text-[var(--flux-accent-ink)] hover:opacity-85 transition-opacity break-words [overflow-wrap:anywhere]"
              >
                {children}
              </a>
            );
          },
          table: ({ children }: { children?: ReactNode }) => (
            <div className="my-4 w-full max-w-full overflow-x-auto rounded-xl border border-[var(--flux-border-strong)] bg-[var(--flux-surface-solid)]/65 shadow-xs">
              <table className="w-full min-w-[440px] text-left border-collapse text-xs sm:text-sm">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }: { children?: ReactNode }) => (
            <thead className="bg-[var(--flux-surface-muted)]/90 border-b border-[var(--flux-border-strong)]">
              {children}
            </thead>
          ),
          tbody: ({ children }: { children?: ReactNode }) => (
            <tbody className="divide-y divide-[var(--flux-border)]">{children}</tbody>
          ),
          tr: ({ children }: { children?: ReactNode }) => (
            <tr className="border-b border-[var(--flux-border)] last:border-b-0 transition-colors hover:bg-[var(--flux-surface-muted)]/35">
              {children}
            </tr>
          ),
          th: ({ children }: { children?: ReactNode }) => (
            <th className="px-4 py-2.5 font-semibold text-[var(--flux-ink-primary)] align-top border-r border-[var(--flux-border)] last:border-r-0">
              {renderWithTableBreaks(children, 'th')}
            </th>
          ),
          td: ({ children }: { children?: ReactNode }) => (
            <td className="px-4 py-2.5 text-[var(--flux-ink-secondary)] align-top border-r border-[var(--flux-border)] last:border-r-0 leading-relaxed">
              {renderWithTableBreaks(children, 'td')}
            </td>
          ),
          pre: ({ children }: { children?: ReactNode }) => <>{children}</>,
          code: ({
            className,
            children,
          }: {
            className?: string;
            children?: ReactNode;
          }) => {
            const raw = String(children ?? '');
            const match = /language-([\w+-]+)/.exec(className ?? '');
            const isBlock = Boolean(match) || raw.includes('\n');

            if (isBlock) {
              const cleanedCode = raw.replace(/\n$/, '');
              const isOpenInProgress =
                isStreaming &&
                activeOpenFenceCode !== null &&
                cleanedCode === activeOpenFenceCode;
              return (
                <CodeBlock
                  language={match?.[1] ?? 'text'}
                  code={cleanedCode}
                  lightweight={isOpenInProgress}
                />
              );
            }

            return (
              <code className="px-1.5 py-0.5 rounded-md text-[0.86em] font-mono bg-[var(--flux-surface-muted)] text-[var(--flux-accent-ink)] border border-[var(--flux-border)]">
                {children}
              </code>
            );
          },
        }}
      >
        {normalizedContent}
      </ReactMarkdown>
    </div>
  );
});
