import { Router } from 'express';
import { isLayerId, type LayerId } from '../../config/settings.ts';
import {
  heuristicLanguage,
  isHeuristicHeavyPrompt,
  routeIntentWithFallback,
  type RouteIntentResult,
} from '../chatEngine.ts';
import { requireFirebaseAuth, type AuthenticatedRequest } from '../middleware/auth.ts';

export const routeIntentRouter = Router();

const MAX_ROUTE_MESSAGE_CHARS = 200_000;

const ATTACHED_HEADER_REGEX = /^\[Attached:\s*([^\]]+)\]\s*\n?/i;

const CASUAL_CHAT_REGEX =
  /^(?:hi+|hey+|hello+|yo+|sup|hii+|assalam\w*(?:\s+alaikum)?|salam|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you\??|how'?s\s+it\s+going\??|what'?s\s+up\??|who\s+are\s+you\??|what\s+can\s+you\s+do\??|thanks?(?:\s+you)?|ty|thx|ok(?:ay)?|cool|nice|great|sure|got\s+it|understood|alright|awesome|bye|goodbye|see\s+ya|gn|gm|kemon\s+(?:acho|achen|aso)\??|ki\s+khobor\??|dhonnobad|tumi\s+ke\??|apni\s+ke\??|হাই|হ্যালো|সালাম|আসসালামু\s+আলাইকুম|কেমন\s+আছো\??|কেমন\s+আছেন\??|ধন্যবাদ|ঠিক\s+আছে|তুমি\s+কে\??)[\s!?.]*$/iu;

const WELLNESS_OR_CRISIS_REGEX =
  /\b(?:kill\s+my\s*self|kms|end\s+my\s+life|commit\s+suicide|suicidal|want\s+to\s+die|self[\s-]harm|hurt\s+my\s*self|stress|stressed|stressing|anxiety|anxious|burnout|burned\s+out|burnt\s+out|overwhelm\w*|panic(?:\s+attack)?|insomnia|can'?t\s+sleep|cant\s+sleep|trouble\s+sleeping|sleep\s+(?:deprived|schedule|hygiene|problem)|exhausted|depressed|depression|lonely|loneliness|hopeless|overthinking|mental\s+health|therapy|cbt|grounding|breathing\s+exercise|procrastinat\w*|exam\s+(?:stress|anxiety|fear)|feeling\s+(?:sad|down|lost|numb|empty|anxious|stressed|overwhelmed))\b|(?:আত্মহত্যা|সুইসাইড|মরে\s*যেতে\s*চাই|মানসিক|চাপ|উদ্বেগ|ভয়|হতাশ|ক্লান্ত|ঘুম\s*আসছে\s*না|মন\s*খারাপ|দুশ্চিন্তা)/iu;

const CODING_CP_REGEX =
  /```|#include\b|\bint\s+main\s*\(|\bstd::|\bvector<|\bdef\s+\w+\s*\(|\bconst\s+\w+\s*=|\bfunction\s+\w+\s*\(|\bconsole\.log\b|\b(?:codeforces|atcoder|icpc|leetcode|c\+\+|cpp|python|javascript|typescript|react|next\.?js|node\.?js|express|sql|postgres|mongodb|firebase|firestore|html|css|tailwind|docker|kubernetes|git|github|linux|bash|time\s+limit|memory\s+limit|tle|mle|wa|rte|segment\s*tree|fenwick|binary\s+indexed\s+tree|lazy\s+propagation|dsu|union[\s-]find|dp|dynamic\s+programming|bitmask\s+dp|tree\s+dp|algorithm|algorithms|data\s+structure|dsa|binary\s+search|dijkstra|bellman[\s-]ford|floyd[\s-]warshall|bfs|dfs|topological\s+sort|shortest\s+path|big[\s-]o|time\s+complexity|space\s+complexity|bug|bugs|debug|debugging|syntax\s+error|runtime\s+error|compile\s+error|stack\s*trace|exception|segfault|null\s+pointer|refactor|unit\s+test|regex|rest\s+api|graphql|webhook|async\/await)\b/i;

const STUDY_ACADEMIC_REGEX =
  /\b(?:study\s*brain|exam|midterm|final\s+exam|quiz|flashcard|flashcards|syllabus|study\s+plan|lecture\s+notes?|class\s+notes?|my\s+notes|chapter\s+\d+|week\s+\d+|page\s+\d+|textbook|summarize|summarise|summary|table\s+of\s+contents|math|mathematics|calculus|integral|integration|derivative|differentiation|differential\s+equation|linear\s+algebra|matrix|matrices|eigenvalue|eigenvector|probability|statistics|discrete\s+math|physics|thermodynamics|electromagnetism|mechanics|kinematics|quantum|optics|chemistry|organic\s+chemistry|stoichiometry|biology|genetics|economics|theorem|proof|prove\s+that|derive|derivation|formula|equation)\b|\$[^$]+\$|\\frac|\\sum|\\int|(?:পরীক্ষা|সাজেশন|নোট|সারাংশ|অধ্যায়|পদার্থবিজ্ঞান|গণিত|রসায়ন|জীববিজ্ঞান)/iu;

/**
 * Instant deterministic local intent classifier (0 API calls).
 * Returns null only for genuinely ambiguous prompts so Gemini's router model
 * is called sparingly, cutting free-tier Gemini RPM roughly in half.
 */
export function classifyIntentFastLocal(params: {
  message: string;
  manualLayer?: LayerId | 'auto' | null;
  currentLayer?: LayerId | null;
}): RouteIntentResult | null {
  const raw = params.message.trim();
  const manualOverride = isLayerId(params.manualLayer) ? params.manualLayer : null;
  const activeThreadCore: LayerId = isLayerId(params.currentLayer) ? params.currentLayer : 'study';

  const attachMatch = ATTACHED_HEADER_REGEX.exec(raw);
  const attachHeader = attachMatch ? attachMatch[1] : '';
  const cleanMessage = attachMatch ? raw.slice(attachMatch[0].length).trim() : raw;

  const language = heuristicLanguage(cleanMessage || raw);
  const heuristicHeavy = isHeuristicHeavyPrompt(cleanMessage || raw);

  // 1. Explicit manual tab selection always wins with 0 API calls
  if (manualOverride) {
    return {
      layer: manualOverride,
      language,
      complexity: manualOverride === 'cse' && heuristicHeavy ? 'heavy' : 'standard',
    };
  }

  // 2. Crisis / wellness / stress / overwhelm / sleep / anxiety -> Flux Core 1.0 (0 API calls)
  if (WELLNESS_OR_CRISIS_REGEX.test(cleanMessage)) {
    return {
      layer: 'wellness',
      language,
      complexity: 'standard',
    };
  }

  // 3. Attached Study Brain file -> Flux Nex Core (0 API calls)
  if (/\bStudy\s+Brain\b/i.test(attachHeader)) {
    return {
      layer: 'study',
      language,
      complexity: 'standard',
    };
  }

  // 4. Attached GitHub file -> Flux Cod Core (0 API calls)
  if (/\bGitHub\b/i.test(attachHeader)) {
    return {
      layer: 'cse',
      language,
      complexity: heuristicHeavy ? 'heavy' : 'standard',
    };
  }

  // 5. Short greetings / casual chat -> stay on current thread's active core (or Flux Nex Core) with 0 API calls
  if (CASUAL_CHAT_REGEX.test(cleanMessage)) {
    return {
      layer: activeThreadCore,
      language,
      complexity: 'standard',
    };
  }

  // 6. Clear coding / CP / debug keywords -> Flux Cod Core (0 API calls)
  if (CODING_CP_REGEX.test(cleanMessage)) {
    return {
      layer: 'cse',
      language,
      complexity: heuristicHeavy ? 'heavy' : 'standard',
    };
  }

  // 7. Explicit exam / math / physics / notes / academic keywords -> Flux Nex Core (0 API calls)
  if (STUDY_ACADEMIC_REGEX.test(cleanMessage)) {
    return {
      layer: 'study',
      language,
      complexity: 'standard',
    };
  }

  // Genuinely ambiguous prompt -> fall through to Gemini router
  return null;
}

routeIntentRouter.post('/', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const message = body.message;
  const rawManualLayer = body.manualLayer;
  const rawCurrentLayer = body.currentLayer;

  if (
    typeof message !== 'string' ||
    message.trim().length === 0 ||
    message.length > MAX_ROUTE_MESSAGE_CHARS
  ) {
    res.status(400).json({
      error: 'InvalidMessage',
      message: 'Field "message" must be a non-empty string under 200,000 characters.',
    });
    return;
  }

  const manualLayer: LayerId | 'auto' | null = isLayerId(rawManualLayer)
    ? rawManualLayer
    : rawManualLayer === 'auto'
      ? 'auto'
      : null;

  const currentLayer: LayerId | null = isLayerId(rawCurrentLayer) ? rawCurrentLayer : null;

  const fastLocal = classifyIntentFastLocal({
    message: message.trim(),
    manualLayer,
    currentLayer,
  });

  const result =
    fastLocal ??
    (await routeIntentWithFallback({
      message: message.trim(),
      manualLayer,
    }));

  // Strict JSON contract: { layer, language, complexity }
  res.json({
    layer: result.layer,
    language: result.language,
    complexity: result.complexity,
  });
});
