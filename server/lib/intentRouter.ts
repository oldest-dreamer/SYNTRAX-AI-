import type { LayerId } from '../../config/settings.ts';

export type SpecialistLane = 'cod' | 'nex' | 'explorer' | 'wellness' | 'casual';

export type TechnicalFocusId =
  | 'study_cse'
  | 'research'
  | 'cp_dsa'
  | 'dev_engineering'
  | 'cybersecurity'
  | 'wellness'
  | 'greeting';

export interface SpecialistLaneContext {
  previousUserMessage?: string;
  previousLane?: SpecialistLane;
}

export interface SpecialistLaneClassification {
  lane: SpecialistLane;
  label: string;
  layer: LayerId;
  technicalFocus: TechnicalFocusId;
  isAutoRouted: boolean;
  enableAutoWebSearch: boolean;
  allowStudyBrainInjection: boolean;
}

/**
 * Hard competitive-programming markers (Codeforces / ICPC copy-paste headers).
 * Any message containing one of these ALWAYS routes to the "cod" lane.
 */
export const HARD_CP_OVERRIDE_REGEX =
  /\btime\s+limit\s+per\s+test\b|\bmemory\s+limit\s+per\s+test\b|\binput\s*copy\b|\boutput\s*copy\b/i;

const EXPLICIT_SAVED_DOC_REGEX =
  /\b(?:study\s*brain|my\s+(?:notes?|pdf|pdfs|doc|docs|document|documents|book|textbook|slides?|syllabus|vault|files?)|saved\s+(?:notes?|pdf|doc|file|files)|uploaded\s+(?:pdf|doc|file|notes?)|from\s+(?:my|the)\s+(?:pdf|notes?|textbook|book|slides?|document)|in\s+my\s+(?:drive|vault|study\s*brain)|page\s+\d+|chapter\s+\d+)\b|(?:আমার\s+নোট|স্টাডি\s*ব্রেইন|পিডিএফ|বই\s*থেকে)/iu;

const WELLNESS_CRISIS_REGEX =
  /\b(?:kill\s+my\s*self|kms|end\s+my\s+life|commit\s+suicide|suicidal|want\s+to\s+die|wanna\s+die|self[\s-]harm|hurt\s+my\s*self)\b|(?:আত্মহত্যা|সুইসাইড|মরে\s*যেতে\s*চাই)/iu;

const WELLNESS_LANE_REGEX =
  /\b(?:kill\s+my\s*self|kms|end\s+my\s+life|commit\s+suicide|suicidal|want\s+to\s+die|wanna\s+die|self[\s-]harm|hurt\s+my\s*self|stress|stressed|stressing|anxiety|anxious|burnout|burned\s+out|burnt\s+out|overwhelm\w*|panic(?:\s+attack)?|insomnia|can'?t\s+sleep|cant\s+sleep|trouble\s+sleeping|sleep\s+(?:deprived|schedule|hygiene|problem|quality|better)|exhausted|depressed|depression|lonely|loneliness|hopeless|overthinking|mental\s+health|emotional\s+support|therapy|cbt|grounding|breathing\s+exercise|procrastinat\w*|can'?t\s+focus|cant\s+focus|focus\s+habits?|study\s+burnout|exam\s+(?:stress|anxiety|fear|panic)|feeling\s+(?:sad|down|lost|numb|empty|anxious|stressed|overwhelmed|tired|unmotivated)|motivat\w+\s+me|cope\s+with|coping\s+with)\b|(?:আত্মহত্যা|সুইসাইড|মরে\s*যেতে\s*চাই|মানসিক|চাপ|উদ্বেগ|ভয়|হতাশ|ক্লান্ত|ঘুম\s*আসছে\s*না|মন\s*খারাপ|দুশ্চিন্তা|ফোকাস\s*করতে\s*পারছি\s*না)/iu;

const CASUAL_GREETING_REGEX =
  /^(?:(?:hi+|hey+|hello+|yo+|sup|hii+)(?:\s+there)?|assalam\w*(?:\s+alaikum)?|salam|good\s+(?:morning|afternoon|evening|night)|(?:hi+|hey+|hello+)[,\s]+how\s+are\s+you\??|how\s+are\s+you\??|how'?s\s+it\s+going\??|what'?s\s+up\??|who\s+are\s+you\??|what\s+can\s+you\s+do\??|thanks?(?:\s+you)?(?:[,\s]+(?:got\s+it|a\s+lot|so\s+much))?|ty|thx|(?:ok(?:ay)?|cool|nice|great|awesome)(?:[,\s]+(?:cool|nice|thanks?|thx|dhonnobad|got\s+it))*|got\s+it|sure|np|no\s+problem|alright|understood|bye|goodbye|see\s+ya|gn|gm|kemon\s+(?:acho|achen|aso)\??|ki\s+khobor\??|dhonnobad|tumi\s+ke\??|apni\s+ke\??|(?:আসসালামু\s+আলাইকুম|সালাম|হাই|হ্যালো)(?:[,\s]+কেমন\s+(?:আছো|আছেন)\??)?|কেমন\s+আছো\??|কেমন\s+আছেন\??|ধন্যবাদ|ঠিক\s+আছে|ওকে|তুমি\s+কে\??)[\s!?.]*$/iu;

const FOLLOW_UP_PHRASE_REGEX =
  /^(?:why(?:\s+not)?|what\s+is\s+(?:this|that|it)|what'?s\s+(?:this|that)|tell\s+me\s+more(?:\s+about\s+(?:this|that|it))?|now\s+solve\s+(?:this|it)|solve\s+(?:this|it|the\s+(?:first|second|1st|2nd)(?:\s+one)?|problem\s*[a-z0-9]+|[a-z0-9])|explain(?:\s+(?:this|it|that|more|again|better|simply|further|deeper|in\s+(?:detail|more\s+detail|bangla|english)))?|more(?:\s+(?:explanation|detail|details|examples?|info|depth))?|in\s+(?:more\s+)?detail|go\s+deeper|expand(?:\s+(?:on\s+)?(?:this|that|it))?|give(?:\s+me)?\s+(?:an?\s+|another\s+|more\s+)?examples?|try\s+again|retry|continue|go\s+on|keep\s+going|fix\s+(?:it|this|that)|debug\s+(?:it|this)|check\s+(?:again|it)|how\s+so|and\s+then|what\s+next|next|shorter|simpler|elaborate(?:\s+more)?|step\s+by\s+step|in\s+bangla|in\s+english|are\s+you\s+sure|still\s+(?:wrong|failing|broken|wa|tle|re|ce)|didn'?t\s+work|doesn'?t\s+work|same\s+error|give\s+(?:me\s+)?(?:the\s+)?code|show\s+(?:me\s+)?(?:the\s+)?code|prove\s+it|another\s+example|first(?:\s+one)?|second(?:\s+one)?|1st|2nd|problem\s*[1-9a-z]|do\s+it|redo|কেন\s*না|কেন|এটা\s*কী|আরও\s*ব্যাখ্যা(?:\s*করো)?|ব্যাখ্যা\s*করো|উদাহরণ\s*দাও|আবার\s*চেষ্টা\s*করো|ঠিক\s*করো|চালিয়ে\s*যাও|পরেরটা)[\s!?.]*$/iu;

const CODE_SYNTAX_OR_CP_HEADER_REGEX =
  /```|#include\b|\bint\s+main\s*\(|\bstd::|\bvector<|\bunordered_map<|\bdef\s+\w+\s*\(|\bfunction\s+\w+\s*\(|\bconst\s+\w+\s*=|\blet\s+\w+\s*=|\bimport\s+\{?[\w*,\s]+\}?\s+from\b|\bSELECT\s+[\w*,.\s]+\s+FROM\b|\bconsole\.log\b|\bpublic\s+static\s+void\s+main\b|\binput\s*copy\b|\boutput\s*copy\b|\btime\s+limit\s+per\s+test\b|\bmemory\s+limit\s+per\s+test\b/i;

const CYBERSECURITY_DOMAIN_REGEX =
  /\b(?:cybersecurity|cyber[\s-]?security|owasp(?:\s+top\s*10)?|cve-\d{4}-\d+|cwe-\d+|nist(?:\s+sp)?|zero[\s-]?trust|threat\s+model(?:ing)?|secure\s+code\s+(?:audit|review)|security\s+audit|pen(?:etration)?\s*test(?:ing)?|ethical\s+ctf|\bctf\b|capture\s+the\s+flag|xss|cross[\s-]?site\s+scripting|csrf|ssrf|sql\s+injection|sqli|idor|rce|command\s+injection|path\s+traversal|buffer\s+overflow|use[\s-]?after[\s-]?free|format\s+string|privilege\s+escalation|authentication\s+bypass|jwt\s+(?:security|attack|signing|verification)|oauth2?|openid\s+connect|pkce|cors\s+(?:policy|misconfiguration|security)|csp|content\s+security\s+policy|hsts|tls(?:\s*1\.[23])?|ssl|mtls|x\.?509|pki|certificate\s+authority|dnssec|doh|dot|bgp\s+hijacking|arp\s+spoofing|mitm|man[\s-]in[\s-]the[\s-]middle|ddos|syn\s+flood|firewall|iptables|nftables|wireshark|tcpdump|cryptography|aes(?:-gcm)?|chacha20|rsa|ecc|ecdsa|ed25519|diffie[\s-]?hellman|hmac|hkdf|pbkdf2|argon2|bcrypt|scrypt|sha[\s-]?(?:256|384|512|3)|digital\s+signature|zero[\s-]?knowledge\s+proof|linux\s+(?:internals|hardening|kernel|permissions|capabilities)|selinux|apparmor|seccomp|ebpf|elf\s+binary|syscalls?|reverse\s+engineering|defensive\s+architecture|hardening)\b/i;

const CP_DSA_DOMAIN_REGEX =
  /\b(?:codeforces|atcoder|leetcode|icpc|hackerrank|cses|spoj|competitive\s+programming|c\+\+20|c\+\+|cpp20|cpp|dsa|data\s+structures?|algorithms?|big[\s-]?o|time\s+complexity|space\s+complexity|segment\s*tree|fenwick|binary\s+indexed\s+tree|lazy\s+propagation|dsu|union[\s-]find|dynamic\s+programming|\bdp\b|bitmask\s+dp|tree\s+dp|digit\s+dp|knapsack|lis|lcs|binary\s+search|ternary\s+search|two\s+pointers|sliding\s+window|monotonic\s+(?:stack|queue)|dijkstra|bellman[\s-]ford|floyd[\s-]warshall|kruskal|prim'?s|topological\s+sort|shortest\s+path|scc|tarjan|kosaraju|max\s+flow|dinic|bipartite\s+matching|\bbfs\b|\bdfs\b|trie|aho[\s-]?corasick|kmp|z[\s-]?algorithm|suffix\s+(?:array|automaton)|heap|priority\s+queue|avl\s+tree|red[\s-]black\s+tree|centroid\s+decomposition|heavy[\s-]?light\s+decomposition|mo'?s\s+algorithm|number\s+theory|modular\s+inverse|sieve\s+of\s+eratosthenes|dry[\s-]?run|visualize\s+(?:the\s+)?(?:dp|graph|tree|algorithm)|\btle\b|\bmle\b|\brte\b|\bwa\b)\b/i;

const DEV_ENGINEERING_DOMAIN_REGEX =
  /\b(?:python|javascript|typescript|tsx|jsx|java|kotlin|swift|rust|golang|go\s+code|php|ruby|html|css|tailwind|react|next\.?js|vue|angular|svelte|node\.?js|express|fastapi|django|flask|spring\s+boot|sql|postgres(?:ql)?|mysql|sqlite|mongodb|redis|firebase|firestore|supabase|prisma|drizzle|graphql|rest\s+api|grpc|api\s+(?:endpoint|route|design|gateway|security)|webhook|websocket|microservice|distributed\s+system|system\s+design|load\s+balancer|message\s+queue|kafka|rabbitmq|docker|kubernetes|k8s|aws|gcp|azure|cloud\s+architecture|ci\/cd|nginx|git|github|git\s+(?:merge|rebase|commit|branch|push|pull)|bash|shell\s+script|regex|regular\s+expression|debug(?:ging)?|fix\s+(?:this|my)\s+(?:code|bug|error|script|app|function)|bug|bugs|syntax\s+error|runtime\s+error|compile\s+error|compilation\s+error|stack\s*trace|traceback|exception|segfault|segmentation\s+fault|null\s*pointer|undefined\s+behavior|memory\s+leak|race\s+condition|refactor|unit\s+test|integration\s+test|write\s+(?:a\s+)?(?:c\+\+|python|js|ts|java|sql|bash|code|script|program|function)|implement\s+(?:a|an|the)?\s*\w+|build\s+(?:a|an|the)?\s*(?:app|web|site|api|backend|frontend|dashboard|component|server|cli|service))\b/i;

const COD_PROGRAMMING_AND_CSE_REGEX = new RegExp(
  `${CYBERSECURITY_DOMAIN_REGEX.source}|${CP_DSA_DOMAIN_REGEX.source}|${DEV_ENGINEERING_DOMAIN_REGEX.source}`,
  'i'
);

const EXPLORER_LIVE_WEB_REGEX =
  /\b(?:research\s+(?:synthesis|paper|papers|review|comparison|overview)|literature\s+(?:review|synthesis|survey)|state\s+of\s+the\s+art|sota|trade[\s-]?off\s+table|architectural\s+comparison|benchmark\s+comparison|compare\s+(?:architectures?|databases?|frameworks?|protocols?|papers?|benchmarks?)|rfc\s*\d{3,5}|cve-\d{4}-\d+|official\s+(?:docs?|documentation|spec|specification|release\s+notes?)|latest\s+(?:version|release|spec|rfc|cve|advisory|paper|benchmark|update)|2025|2026|2027|search\s+the\s+web|look\s+up\s+online|web\s+research|arxiv|ieee|acm\s+paper|current\s+(?:version|spec|standard|status))\b|(?:গবেষণা|রিসার্চ|সর্বশেষ\s+ভার্সন)/iu;

const NEX_STUDY_ACADEMIC_REGEX =
  /\b(?:study\s*brain|exam|midterm|final\s+exam|finals|mock\s+exam|quiz|flashcard|flashcards|syllabus|study\s+(?:plan|guide)|note\s+summary|lecture\s+(?:notes?|slides?)|class\s+notes?|coursework|semester|assignment|homework|essay|case\s+study|lab\s+report|chapter\s+\d+|week\s+\d+|page\s+\d+|textbook|pdf|summarize|summarise|summary|table\s+of\s+contents|computer\s+architecture|pipelining|cache\s+coherence|risc[\s-]v|mips|assembly\s+language|alu|registers?|instruction\s+set|memory\s+hierarchy|booting\s+sequence|ipos\s+cycle|operating\s+systems?|\bos\b\s+(?:scheduling|paging|deadlock|threads?|process(?:es)?|kernel|memory)|deadlock|semaphore|mutex|paging|virtual\s+memory|page\s+fault|tlb|cpu\s+scheduling|round\s+robin|banker'?s\s+algorithm|process\s+vs\s+thread|dbms|database\s+(?:normalization|indexing|schema|design|transaction)|acid\s+properties|1nf|2nf|3nf|bcnf|isolation\s+level|b\+?\s*tree|computer\s+networks?|networking|osi\s+model|tcp\s+vs\s+udp|tcp\s+handshake|subnet(?:ting)?|cidr|routing\s+protocol|digital\s+logic|karnaugh|k[\s-]?map|boolean\s+algebra|flip[\s-]?flop|multiplexer|fsm|finite\s+state\s+machine|compiler\s+design|lexer|parser|automata|turing\s+machine|context[\s-]free\s+grammar|math|mathematics|calculus|integral|integration|derivative|differentiation|differential\s+equation|laplace|fourier|taylor\s+series|limit\s+as|linear\s+algebra|matrix|matrices|determinant|eigenvalue|eigenvector|vector\s+space|svd|probability|bayes|random\s+variable|distribution|expectation|variance|statistics|hypothesis\s+test|discrete\s+math|graph\s+theory\s+proof|induction|pigeonhole|recurrence\s+relation|combinatorics|set\s+theory|propositional\s+logic|predicate\s+logic|physics|chemistry|organic\s+chemistry|inorganic\s+chemistry|stoichiometry|thermodynamics|electromagnetism|quantum|optics|mechanics|statics|dynamics|circuits|signal\s+processing|biology|genetics|anatomy|physiology|biochemistry|pharmacology|pathology|microbiology|ecology|economics|macroeconomics|microeconomics|econometrics|finance|accounting|balance\s+sheet|marketing|management|history|literature|philosophy|psychology|sociology|political\s+science|international\s+relations|jurisprudence|law|linguistics|theorem|proof|prove\s+that|derive|derivation|formula|equation|explain|teach\s+me|compare|contrast|difference\s+between|how\s+does\b|why\s+does\b|what\s+is\b|concept\s+of|intuition\s+(?:behind|for))\b|\$[^$]+\$|\\frac|\\sum|\\int|(?:পরীক্ষা|সাজেশন|নোট|সারাংশ|অধ্যায়|গণিত|পদার্থবিজ্ঞান|রসায়ন|জীববিজ্ঞান|অর্থনীতি|ইতিহাস|ব্যাখ্যা|বুঝিয়ে\s*দাও|প্রমাণ\s*করো)/iu;

const MATH_PROOF_PRIMARY_REGEX =
  /\b(?:prove\s+(?:by|that)|mathematical\s+induction|closed\s+form|recurrence(?:\s+relation)?|theorem|lemma|corollary|proof\s+of|derive\s+the\s+(?:formula|closed\s+form|equation))\b/i;

const EXPLICIT_CODING_ACTION_REGEX =
  /\b(?:debug|fix\s+(?:this|my|the)\s+(?:code|bug|error|script|app|function|binary\s+search)|segmentation\s+fault|segfault|compile\s+error|runtime\s+error|syntax\s+error|traceback|stack\s*trace|implement|refactor|write\s+(?:a\s+)?(?:c\+\+|python|js|ts|java|sql|bash|code|script|program|function)|build\s+(?:a|an|the)?\s*(?:app|web|site|api|backend|frontend))\b/i;

const EXPLICIT_EXPLORER_OVERRIDE_REGEX =
  /\b(?:search\s+the\s+web|look\s+up\s+online|web\s+research|literature\s+(?:review|synthesis|survey)|research\s+synthesis|deep\s+(?:technical\s+)?research|trade[\s-]?off\s+table|architectural\s+comparison|latest\s+(?:release|version|cve|rfc|spec|paper))\b/i;

export function explicitlyReferencesSavedDocs(message: string): boolean {
  return EXPLICIT_SAVED_DOC_REGEX.test(message);
}

/**
 * Counts how many Codeforces problem blocks ("time limit per test") appear in a message.
 */
export function countCodeforcesProblemBlocks(message: string): number {
  const matches = (message ?? '').match(/\btime\s+limit\s+per\s+test\b/gi);
  return matches ? matches.length : 0;
}

/**
 * Best-effort extraction of Codeforces problem titles right before each
 * "time limit per test" header so multi-problem prompts can list each problem clearly.
 */
export function extractCodeforcesProblemTitles(message: string): string[] {
  const lines = (message ?? '').replace(/\r\n/g, '\n').split('\n');
  const titles: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (!/\btime\s+limit\s+per\s+test\b/i.test(lines[i])) {
      continue;
    }
    let found = '';
    for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
      const candidate = lines[j].trim();
      if (!candidate) continue;
      if (
        candidate.length <= 90 &&
        !/^(?:memory\s+limit|input|output|standard\s+input|standard\s+output|---)/i.test(candidate)
      ) {
        found = candidate;
        break;
      }
    }
    titles.push(found || `Problem ${titles.length + 1}`);
  }

  return titles;
}

export const FREE_LONG_FORM_WORD_CAP = 4000;
const DEFAULT_LONG_FORM_TARGET_WORDS = 2500;
const MIN_EXPLICIT_LONG_FORM_WORDS = 800;
const TARGET_WORDS_PER_SECTION = 500;

export interface LongFormPlan {
  enabled: boolean;
  requestedWords: number | null;
  targetWords: number;
  sectionCount: number;
  wordsPerSection: number;
  wasCappedForFreeTier: boolean;
}

const LONG_FORM_EXPLICIT_WORD_COUNT_REGEX =
  /\b(\d{1,3}(?:,\d{3})+|\d{3,6})\s*\+?\s*words?\b/i;

const LONG_FORM_KEYWORD_REGEX =
  /\b(?:essay|full\s+explanation|long[\s-]form|in[\s-]depth\s+(?:essay|article|guide|report|explanation|analysis)|comprehensive\s+(?:guide|essay|explanation|overview|analysis)|complete\s+(?:guide|explanation)|(?:write|give|provide|make)\s+(?:me\s+)?(?:a\s+|an\s+|it\s+|this\s+)?(?:very\s+)?(?:long|detailed)|(?:very\s+)?(?:long|detailed)\s+(?:explanation|answer|overview|breakdown|notes?|article|guide|report|analysis|summary|write[\s-]?up)|explain\s+(?:this\s+|it\s+|that\s+)?in\s+(?:full|great)\s+detail)\b/i;

const LONG_FORM_STANDALONE_KEYWORD_REGEX =
  /^(?:(?:please\s+)?(?:long|detailed|essay|full\s+explanation)(?:\s+please)?|(?:make\s+it|write\s+it|explain)\s+(?:long|detailed))[\s!?.]*$/i;

const NON_LONG_FORM_LONG_PHRASES_REGEX =
  /\b(?:long\s+long|long\s+int|long\s+double|how\s+long|too\s+long|as\s+long\s+as|so\s+long|long\s+ago|long\s+term|long\s+run)\b/i;

const EXPANSION_FOLLOW_UP_REGEX =
  /\b(?:explain\s+more|tell\s+me\s+more|more\s+explanation|more\s+detail(?:s)?|in\s+(?:more\s+)?detail|go\s+deeper|elaborate|expand\s+on|give\s+(?:me\s+)?(?:more|another)\s+example)\b|^(?:more|continue|go\s+on|keep\s+going|আরও\s*ব্যাখ্যা(?:\s*করো)?)[\s!?.]*$/iu;

export function isExpansionFollowUp(message: string): boolean {
  const trimmed = (message ?? '').trim();
  return trimmed.length > 0 && EXPANSION_FOLLOW_UP_REGEX.test(trimmed);
}

/**
 * Detects whether a user prompt requests Long-Form multi-section generation
 * (e.g. "3000 words", "essay", "full explanation", "long", "detailed").
 * Caps at 4000 words for Free users; Admin is unlimited.
 */
export function detectLongFormRequest(
  message: string,
  options: { isAdmin: boolean; lane: SpecialistLane }
): LongFormPlan {
  const disabled: LongFormPlan = {
    enabled: false,
    requestedWords: null,
    targetWords: 0,
    sectionCount: 0,
    wordsPerSection: TARGET_WORDS_PER_SECTION,
    wasCappedForFreeTier: false,
  };

  const trimmed = (message ?? '').trim();
  if (!trimmed || options.lane === 'casual' || options.lane === 'wellness') {
    return disabled;
  }

  // Never trigger multi-part essay generation on Codeforces / CP problem statements
  if (HARD_CP_OVERRIDE_REGEX.test(trimmed)) {
    return disabled;
  }

  let requestedWords: number | null = null;
  const wordMatch = trimmed.match(LONG_FORM_EXPLICIT_WORD_COUNT_REGEX);
  if (wordMatch) {
    const parsed = Number.parseInt(wordMatch[1].replace(/,/g, ''), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      requestedWords = parsed;
    }
  }

  // Explicit small word count (e.g., "in 200 words") -> single normal response, NOT multi-part
  if (requestedWords !== null && requestedWords < MIN_EXPLICIT_LONG_FORM_WORDS) {
    return disabled;
  }

  const sanitizedForLongCheck = trimmed.replace(NON_LONG_FORM_LONG_PHRASES_REGEX, ' ');
  const triggeredByWordCount =
    requestedWords !== null && requestedWords >= MIN_EXPLICIT_LONG_FORM_WORDS;
  const triggeredByKeyword =
    LONG_FORM_KEYWORD_REGEX.test(sanitizedForLongCheck) ||
    LONG_FORM_STANDALONE_KEYWORD_REGEX.test(sanitizedForLongCheck) ||
    (options.lane === 'nex' &&
      /\b(?:long|detailed)\b/i.test(sanitizedForLongCheck) &&
      !/\b(?:brief|short|concise|briefly)\b/i.test(sanitizedForLongCheck));

  if (!triggeredByWordCount && !triggeredByKeyword) {
    return disabled;
  }

  const rawTarget = requestedWords ?? DEFAULT_LONG_FORM_TARGET_WORDS;
  const wasCappedForFreeTier = !options.isAdmin && rawTarget > FREE_LONG_FORM_WORD_CAP;
  const targetWords = wasCappedForFreeTier ? FREE_LONG_FORM_WORD_CAP : rawTarget;

  // Plan sections at ~400–600 words each (centered around 500 words/section)
  const sectionCount = Math.max(2, Math.round(targetWords / TARGET_WORDS_PER_SECTION));
  const wordsPerSection = Math.max(400, Math.min(600, Math.round(targetWords / sectionCount)));

  return {
    enabled: true,
    requestedWords,
    targetWords,
    sectionCount,
    wordsPerSection,
    wasCappedForFreeTier,
  };
}

function normalizeSelectedCore(selectedCore: string): 'auto' | 'cod' | 'nex' | 'wellness' {
  const normalized = (selectedCore ?? 'auto').trim().toLowerCase();
  if (normalized === 'cod' || normalized === 'cse') {
    return 'cod';
  }
  if (normalized === 'nex' || normalized === 'study') {
    return 'nex';
  }
  if (normalized === 'core1' || normalized === 'wellness') {
    return 'wellness';
  }
  return 'auto';
}

function inferCodTechnicalFocus(message: string): 'cybersecurity' | 'cp_dsa' | 'dev_engineering' {
  if (HARD_CP_OVERRIDE_REGEX.test(message)) {
    return 'cp_dsa';
  }
  if (CYBERSECURITY_DOMAIN_REGEX.test(message)) {
    return 'cybersecurity';
  }
  if (CP_DSA_DOMAIN_REGEX.test(message) && !DEV_ENGINEERING_DOMAIN_REGEX.test(message)) {
    return 'cp_dsa';
  }
  if (DEV_ENGINEERING_DOMAIN_REGEX.test(message)) {
    return 'dev_engineering';
  }
  return 'cp_dsa';
}

function buildAutoLaneClassification(
  lane: SpecialistLane,
  referencesSavedDoc: boolean,
  codFocus?: 'cybersecurity' | 'cp_dsa' | 'dev_engineering'
): SpecialistLaneClassification {
  switch (lane) {
    case 'cod': {
      const technicalFocus = codFocus ?? 'cp_dsa';
      const label =
        technicalFocus === 'cybersecurity'
          ? 'Auto → Cod Cilo · Cybersecurity'
          : technicalFocus === 'dev_engineering'
            ? 'Auto → Cod Cilo · Software Dev'
            : 'Auto → Cod Cilo · CP & DSA';
      return {
        lane: 'cod',
        label,
        layer: 'cse',
        technicalFocus,
        isAutoRouted: true,
        enableAutoWebSearch: false,
        allowStudyBrainInjection: referencesSavedDoc,
      };
    }
    case 'explorer':
      return {
        lane: 'explorer',
        label: 'Auto → Std Arther · Research',
        layer: 'study',
        technicalFocus: 'research',
        isAutoRouted: true,
        enableAutoWebSearch: true,
        allowStudyBrainInjection: false,
      };
    case 'wellness':
      return {
        lane: 'wellness',
        label: 'Auto → Syntrax Core',
        layer: 'wellness',
        technicalFocus: 'wellness',
        isAutoRouted: true,
        enableAutoWebSearch: false,
        allowStudyBrainInjection: false,
      };
    case 'casual':
      return {
        lane: 'casual',
        label: 'Auto',
        layer: 'study',
        technicalFocus: 'greeting',
        isAutoRouted: true,
        enableAutoWebSearch: false,
        allowStudyBrainInjection: false,
      };
    case 'nex':
    default:
      return {
        lane: 'nex',
        label: 'Auto → Std Arther · Study & Exam Prep',
        layer: 'study',
        technicalFocus: 'study_cse',
        isAutoRouted: true,
        enableAutoWebSearch: false,
        allowStudyBrainInjection: true,
      };
  }
}

function isRealGreetingOrSmallTalk(trimmed: string, hasImage: boolean): boolean {
  if (hasImage || !trimmed || trimmed.length > 80) {
    return false;
  }
  if (
    HARD_CP_OVERRIDE_REGEX.test(trimmed) ||
    CODE_SYNTAX_OR_CP_HEADER_REGEX.test(trimmed) ||
    COD_PROGRAMMING_AND_CSE_REGEX.test(trimmed) ||
    EXPLORER_LIVE_WEB_REGEX.test(trimmed) ||
    WELLNESS_LANE_REGEX.test(trimmed) ||
    FOLLOW_UP_PHRASE_REGEX.test(trimmed)
  ) {
    return false;
  }
  if (CASUAL_GREETING_REGEX.test(trimmed)) {
    return true;
  }
  return false;
}

function isShortOrFollowUp(trimmed: string, hasImage: boolean): boolean {
  if (!trimmed || hasImage) {
    return false;
  }
  if (FOLLOW_UP_PHRASE_REGEX.test(trimmed)) {
    return true;
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length > 0 && words.length <= 6 && trimmed.length <= 60) {
    return true;
  }
  return false;
}

/**
 * Strictly locks every incoming message into ONE isolated specialist lane:
 * "cod" | "nex" | "explorer" | "wellness" | "casual".
 *
 * - Hard CP override: messages containing "time limit per test", "memory limit per test",
 *   "InputCopy", or "OutputCopy" ALWAYS route to "cod".
 * - Explicit cores ("cod"/"cse", "nex"/"study", "core1"/"wellness") honor the user's
 *   chosen core while maintaining strict prompt & tool isolation.
 * - Context-aware "auto" routing preserves the thread's previous lane on short replies
 *   and follow-ups ("why not", "now solve this", "explain", "try again", "continue", "fix it")
 *   instead of dropping to "casual". "casual" is only for real greetings/small talk with no
 *   recent technical context.
 */
export function classifySpecialistLane(
  message: string,
  hasImage: boolean,
  selectedCore: string,
  context?: SpecialistLaneContext
): SpecialistLaneClassification {
  const trimmed = (message ?? '').trim();
  const explicitCore = normalizeSelectedCore(selectedCore);
  const referencesSavedDoc = explicitlyReferencesSavedDocs(trimmed);

  // Hard override: Codeforces / CP statement markers ALWAYS route to "cod"
  if (HARD_CP_OVERRIDE_REGEX.test(trimmed)) {
    return {
      lane: 'cod',
      label: explicitCore === 'auto' ? 'Auto → Cod Cilo · CP & DSA' : 'Cod Cilo',
      layer: 'cse',
      technicalFocus: 'cp_dsa',
      isAutoRouted: explicitCore === 'auto',
      enableAutoWebSearch: false,
      allowStudyBrainInjection: referencesSavedDoc,
    };
  }

  // Explicit user-selected core: honor selection with strict isolation
  if (explicitCore === 'cod') {
    return {
      lane: 'cod',
      label: 'Cod Cilo',
      layer: 'cse',
      technicalFocus: inferCodTechnicalFocus(trimmed),
      isAutoRouted: false,
      enableAutoWebSearch: false,
      allowStudyBrainInjection: referencesSavedDoc,
    };
  }
  if (explicitCore === 'nex') {
    return {
      lane: 'nex',
      label: 'Std Arther',
      layer: 'study',
      technicalFocus: 'study_cse',
      isAutoRouted: false,
      enableAutoWebSearch: false,
      allowStudyBrainInjection: true,
    };
  }
  if (explicitCore === 'wellness') {
    return {
      lane: 'wellness',
      label: 'Syntrax Core',
      layer: 'wellness',
      technicalFocus: 'wellness',
      isAutoRouted: false,
      enableAutoWebSearch: false,
      allowStudyBrainInjection: false,
    };
  }

  // Resolve thread context (previous lane or inferred from previous user message)
  let previousLane: SpecialistLane | undefined = context?.previousLane;
  if (!previousLane && context?.previousUserMessage?.trim()) {
    previousLane = classifySpecialistLane(context.previousUserMessage, false, 'auto').lane;
  }
  const activePreviousLane: SpecialistLane | undefined =
    previousLane && previousLane !== 'casual' ? previousLane : undefined;
  const hasRecentTechnicalContext =
    activePreviousLane === 'cod' ||
    activePreviousLane === 'nex' ||
    activePreviousLane === 'explorer';

  // Auto mode: strictly lock into ONE isolated specialist lane across the 6 core technical disciplines
  // 1a. Crisis / self-harm ALWAYS takes priority -> "wellness"
  if (WELLNESS_CRISIS_REGEX.test(trimmed)) {
    return buildAutoLaneClassification('wellness', false);
  }

  // 1b. Context-aware follow-up continuity: keep the previous lane for short replies / follow-ups
  if (
    activePreviousLane &&
    isShortOrFollowUp(trimmed, hasImage) &&
    !WELLNESS_LANE_REGEX.test(trimmed) &&
    !EXPLICIT_EXPLORER_OVERRIDE_REGEX.test(trimmed) &&
    !CODE_SYNTAX_OR_CP_HEADER_REGEX.test(trimmed) &&
    !referencesSavedDoc
  ) {
    const explicitNewCodSignal =
      activePreviousLane !== 'cod' &&
      !FOLLOW_UP_PHRASE_REGEX.test(trimmed) &&
      COD_PROGRAMMING_AND_CSE_REGEX.test(trimmed);
    const explicitNewExplorerSignal =
      activePreviousLane !== 'explorer' &&
      !FOLLOW_UP_PHRASE_REGEX.test(trimmed) &&
      EXPLORER_LIVE_WEB_REGEX.test(trimmed);

    if (!explicitNewCodSignal && !explicitNewExplorerSignal) {
      return buildAutoLaneClassification(
        activePreviousLane,
        referencesSavedDoc,
        activePreviousLane === 'cod' ? inferCodTechnicalFocus(trimmed) : undefined
      );
    }
  }

  // 2. Wellness / stress / burnout / sleep / emotional support — UNLESS user is asking to fix/debug code
  if (
    WELLNESS_LANE_REGEX.test(trimmed) &&
    !CODE_SYNTAX_OR_CP_HEADER_REGEX.test(trimmed) &&
    !EXPLICIT_CODING_ACTION_REGEX.test(trimmed)
  ) {
    return buildAutoLaneClassification('wellness', false);
  }

  // 3. Real greetings ONLY when there is NO recent technical context
  if (!hasRecentTechnicalContext && isRealGreetingOrSmallTalk(trimmed, hasImage)) {
    return buildAutoLaneClassification('casual', false);
  }

  // 4. Explicit research synthesis / architectural comparison / RFC / CVE web research -> "explorer" (Research Mode)
  if (
    EXPLICIT_EXPLORER_OVERRIDE_REGEX.test(trimmed) &&
    !CODE_SYNTAX_OR_CP_HEADER_REGEX.test(trimmed)
  ) {
    return buildAutoLaneClassification('explorer', false);
  }

  // 5. Math proof / recurrence derivation or explicit saved Study Brain / PDF book query -> "nex" (Study & CSE Core)
  if (
    (MATH_PROOF_PRIMARY_REGEX.test(trimmed) && !EXPLICIT_CODING_ACTION_REGEX.test(trimmed)) ||
    (referencesSavedDoc && !CODE_SYNTAX_OR_CP_HEADER_REGEX.test(trimmed) && !EXPLICIT_CODING_ACTION_REGEX.test(trimmed))
  ) {
    return buildAutoLaneClassification('nex', true);
  }

  // 6. Cybersecurity, CP/DSA, or Full-Stack Dev & Engineering -> "cod" with dedicated technical focus
  if (
    CODE_SYNTAX_OR_CP_HEADER_REGEX.test(trimmed) ||
    CYBERSECURITY_DOMAIN_REGEX.test(trimmed) ||
    CP_DSA_DOMAIN_REGEX.test(trimmed) ||
    DEV_ENGINEERING_DOMAIN_REGEX.test(trimmed)
  ) {
    return buildAutoLaneClassification('cod', referencesSavedDoc, inferCodTechnicalFocus(trimmed));
  }

  // 7. Research Mode (literature synthesis, RFC/CVE/benchmark comparisons, latest tech specs) -> "explorer"
  if (EXPLORER_LIVE_WEB_REGEX.test(trimmed) && !referencesSavedDoc) {
    return buildAutoLaneClassification('explorer', false);
  }

  // 8. University study & exams across ALL disciplines -> "nex"
  if (NEX_STUDY_ACADEMIC_REGEX.test(trimmed) || referencesSavedDoc || hasImage) {
    return buildAutoLaneClassification('nex', true);
  }

  // If we have an active previous lane and no strong new-domain signal, preserve it
  if (activePreviousLane) {
    return buildAutoLaneClassification(
      activePreviousLane,
      referencesSavedDoc,
      activePreviousLane === 'cod' ? inferCodTechnicalFocus(trimmed) : undefined
    );
  }

  // Default for substantive study/academic/off-mission check -> Study & Exam Prep ("nex")
  return buildAutoLaneClassification('nex', true);
}
