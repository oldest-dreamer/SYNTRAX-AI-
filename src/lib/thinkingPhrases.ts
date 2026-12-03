import type { LayerId } from '../../config/settings';
import { looksLikeFullCpStatement, looksLikeLiveWebQuery } from './chatApi';

export interface ThinkingPhraseContext {
  userMessage: string;
  activeCore?: LayerId;
  deepSolve?: boolean;
  webSearch?: boolean;
  hasStudyBrainContext?: boolean;
  hasToolContext?: boolean;
  hasImages?: boolean;
  hasVideo?: boolean;
}

export const THINKING_PHRASE_INTERVAL_MS = 2800;

const CASUAL_GREETING_REGEX =
  /^(?:hi+|hey+|hello+|yo+|sup|hii+|assalam\w*(?:\s+alaikum)?|salam|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you\??|how'?s\s+it\s+going\??|what'?s\s+up\??|who\s+are\s+you\??|what\s+can\s+you\s+do\??|thanks?(?:\s+you)?|ty|ok(?:ay)?|cool|nice|great|bye|goodbye|kemon\s+(?:acho|achen|aso)\??|ki\s+khobor\??|dhonnobad|tumi\s+ke\??|apni\s+ke\??|হাই|হ্যালো|সালাম|আসসালামু\s+আলাইকুম|কেমন\s+আছো\??|কেমন\s+আছেন\??|ধন্যবাদ|তুমি\s+কে\??)[\s!?.]*$/iu;

const CP_ALGORITHM_SIGNAL_REGEX =
  /\b(?:codeforces|atcoder|icpc|div\s*[1-4]\b|leetcode\s+hard|segment\s*tree|fenwick|binary\s+indexed\s+tree|lazy\s+propagation|heavy[\s-]light|hld|centroid\s+decomposition|dsu|union[\s-]find|dinic|max[\s-]?flow|min[\s-]?cut|suffix\s+automaton|suffix\s+array|aho[\s-]corasick|manacher|bitmask\s+dp|digit\s+dp|tree\s+dp|sos\s+dp|convex\s+hull\s+trick|li\s+chao|mo'?s\s+algorithm|sqrt\s+decomposition|ntt|fft|grundy|nim\s+game|time\s+limit\s+per\s+test|memory\s+limit|subtask|998244353|10\^[5-9]|2\s*[·*×]\s*10\^5|t\s+test\s+cases|competitive\s+programming)\b/i;

const CODING_SIGNAL_REGEX =
  /```|[{};]|#include\b|\bint\s+main\b|\b(?:code|coding|leetcode|algorithm|dsa|debug|bug|error|exception|stack\s*trace|compile|runtime|tle|mle|wa|cpp|c\+\+|python|javascript|typescript|react|node\.?js|sql|regex|api|github|git|docker|linux|bash|function|class|array|dp|dynamic\s+programming|graph|tree|binary\s+search|complexity|big[\s-]o|refactor|css|html|tailwind|firebase|firestore)\b/i;

const STUDY_SIGNAL_REGEX =
  /\b(?:explain|derive|derivation|proof|prove|theorem|formula|equation|integral|derivative|matrix|eigenvalue|calculus|algebra|probability|statistics|physics|chemistry|biology|exam|midterm|final|quiz|flashcard|syllabus|chapter|lecture|notes|study\s+plan|summarize|summary|compare|difference\s+between|definition|os|dbms|networking|automata|discrete\s+math)\b|\$[^$]+\$|\\frac|\\sum|\\int/i;

const WELLNESS_SIGNAL_REGEX =
  /\b(?:stress|stressed|anxiety|anxious|burnout|burned\s+out|overwhelmed|panic|procrastinat\w*|sleep|insomnia|exhausted|depressed|lonely|sad|hopeless|mental\s+health|cbt|reframe|grounding|breathing|overthinking|pressure|scared|tired\s+of|suicid\w*|self[\s-]harm)\b|(?:মানসিক|চাপ|উদ্বেগ|ভয়|হতাশ|ক্লান্ত|ঘুম|পরীক্ষার\s*ভয়|মন\s*খারাপ|দুশ্চিন্তা)/iu;

const CASUAL_POOL = ['Thinking...'] as const;

const CP_DEEP_SOLVE_POOL = [
  'Parsing constraints & time limits...',
  'Testing small hand-worked cases...',
  'Looking for structural invariants...',
  'Ruling out suboptimal complexities...',
  'Checking graph, tree & DP properties...',
  'Proving correctness & edge cases...',
  'Dry-running logic against sample tests...',
  'Checking 64-bit overflow & indexing...',
  'Writing clean, optimal C++20...',
] as const;

const GENERAL_CODING_POOL = [
  'Tracing code & execution paths...',
  'Checking edge cases & types...',
  'Evaluating time & space tradeoffs...',
  'Spotting subtle bugs & off-by-ones...',
  'Structuring clean implementation...',
] as const;

const STUDY_BRAIN_POOL = [
  'Scanning Study Brain pages...',
  'Cross-referencing matching sections...',
  'Pulling exact formulas & citations...',
  'Connecting concepts across chapters...',
  'Synthesizing page-grounded notes...',
] as const;

const ACADEMIC_STUDY_POOL = [
  'Unpacking core concepts & definitions...',
  'Setting up derivations & formulas...',
  'Checking boundary conditions & units...',
  'Building a clear step-by-step walkthrough...',
  'Preparing an illustrative example...',
] as const;

const IMAGE_ATTACHED_POOL = [
  'Inspecting image details & layout...',
  'Reading text, code & equations...',
  'Verifying details from screenshot...',
  'Drafting clear breakdown...',
] as const;

const VIDEO_ATTACHED_POOL = [
  'Analyzing video frames & content...',
  'Checking key moments & details...',
  'Reviewing visuals, slides & speech...',
  'Putting together a clear breakdown...',
] as const;

const GITHUB_WEB_POOL = [
  'Reading source structure...',
  'Extracting key files & sections...',
  'Synthesizing relevant details...',
] as const;

const WEB_SEARCH_POOL = [
  'Searching the web for current info...',
  'Checking recent sources & facts...',
  'Verifying details across results...',
  'Synthesizing grounded answer...',
] as const;

const WELLNESS_POOL = [
  'Taking in what you shared...',
  'Thinking through practical next steps...',
  'Putting together a grounded response...',
] as const;

/**
 * Keeps the logical opening phrase first and Fisher-Yates shuffles the remaining
 * phrases so long reasoning turns stay varied without repeating robotically.
 */
function shufflePreservingOpener(pool: readonly string[]): string[] {
  if (pool.length <= 2) {
    return [...pool];
  }
  const [opener, ...rest] = pool;
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = rest[i];
    rest[i] = rest[j];
    rest[j] = tmp;
  }
  return [opener, ...rest];
}

export type ThinkingCategoryId =
  | 'casual'
  | 'cp_deep_solve'
  | 'web_search'
  | 'video'
  | 'image'
  | 'study_brain'
  | 'github_web'
  | 'coding'
  | 'study'
  | 'wellness';

export function resolveThinkingCategory(ctx: ThinkingPhraseContext): ThinkingCategoryId {
  const trimmed = ctx.userMessage.trim();
  const hasCpSignal =
    Boolean(ctx.deepSolve) ||
    looksLikeFullCpStatement(trimmed) ||
    CP_ALGORITHM_SIGNAL_REGEX.test(trimmed);

  if (ctx.deepSolve) {
    return 'cp_deep_solve';
  }

  if (ctx.hasVideo) {
    return 'video';
  }

  if (ctx.webSearch === true) {
    return 'web_search';
  }

  if (ctx.hasImages) {
    return 'image';
  }

  if (ctx.hasStudyBrainContext) {
    return 'study_brain';
  }

  if (ctx.hasToolContext) {
    return 'github_web';
  }

  if (ctx.webSearch !== false && looksLikeLiveWebQuery(trimmed)) {
    return 'web_search';
  }

  const hasCodingSignal = CODING_SIGNAL_REGEX.test(trimmed);
  const hasStudySignal = STUDY_SIGNAL_REGEX.test(trimmed);
  const hasWellnessSignal = WELLNESS_SIGNAL_REGEX.test(trimmed);

  // Casual / everyday conversation: stay minimal and natural
  if (!hasCpSignal && !hasCodingSignal && !hasStudySignal && !hasWellnessSignal) {
    if (CASUAL_GREETING_REGEX.test(trimmed) || trimmed.length <= 80 || !ctx.activeCore) {
      return 'casual';
    }
  }

  if (hasCpSignal) {
    return 'cp_deep_solve';
  }

  if (hasCodingSignal) {
    return 'coding';
  }

  if (ctx.activeCore === 'wellness' || (!ctx.activeCore && hasWellnessSignal)) {
    return 'wellness';
  }

  if (ctx.activeCore === 'cse') {
    return 'coding';
  }

  if (ctx.activeCore === 'study' || hasStudySignal) {
    return 'study';
  }

  return 'casual';
}

export function buildThinkingPhraseSequence(ctx: ThinkingPhraseContext): string[] {
  const category = resolveThinkingCategory(ctx);
  switch (category) {
    case 'cp_deep_solve':
      return shufflePreservingOpener(CP_DEEP_SOLVE_POOL);
    case 'web_search':
      return [...WEB_SEARCH_POOL];
    case 'video':
      return [...VIDEO_ATTACHED_POOL];
    case 'image':
      return shufflePreservingOpener(IMAGE_ATTACHED_POOL);
    case 'study_brain':
      return shufflePreservingOpener(STUDY_BRAIN_POOL);
    case 'github_web':
      return shufflePreservingOpener(GITHUB_WEB_POOL);
    case 'coding':
      return shufflePreservingOpener(GENERAL_CODING_POOL);
    case 'study':
      return shufflePreservingOpener(ACADEMIC_STUDY_POOL);
    case 'wellness':
      return shufflePreservingOpener(WELLNESS_POOL);
    case 'casual':
    default:
      return [...CASUAL_POOL];
  }
}
