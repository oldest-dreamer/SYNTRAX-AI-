import { doc, getDoc, serverTimestamp, setDoc, Timestamp } from 'firebase/firestore';
import {
  DEFAULT_ANSWER_STYLE,
  isAnswerStyle,
  type AnswerStyle,
} from '../../config/prompts';
import type { PreferredLanguageOption } from '../../config/settings';
import { db, handleFirestoreError, OperationType } from './firebase';

export type ProfileResponseLanguage =
  | 'English'
  | 'Bangla (বাংলা)'
  | 'English + Bangla Mix';

export type ProfileCodingLanguage =
  | 'C++20'
  | 'Python'
  | 'TypeScript / JS'
  | 'Java'
  | 'Auto';

export type ProfileExplanationStyle =
  | 'Concise & Exam-Focused'
  | 'Step-by-Step Worked Solutions'
  | 'Deep Conceptual & Intuition';

export interface UserLearningProfile {
  displayName: string;
  role: string;
  language: ProfileResponseLanguage;
  codingLanguage: ProfileCodingLanguage;
  explanationStyle: ProfileExplanationStyle;
  answerStyle?: AnswerStyle;
  customInstructions: string;
  updatedAt?: string;
}

export interface UserProfileRequestPayload {
  role?: string;
  language: ProfileResponseLanguage;
  codingLanguage: ProfileCodingLanguage;
  explanationStyle: ProfileExplanationStyle;
  customInstructions: string;
}

export const MAX_CUSTOM_INSTRUCTIONS_CHARS = 500;
export const MAX_ROLE_CHARS = 100;
export const MAX_DISPLAY_NAME_CHARS = 100;

export const PROFILE_LANGUAGE_OPTIONS: ReadonlyArray<{
  value: ProfileResponseLanguage;
  label: string;
  hint: string;
}> = [
  { value: 'English', label: 'English', hint: 'Clear English responses' },
  {
    value: 'Bangla (বাংলা)',
    label: 'Bangla (বাংলা)',
    hint: 'Natural Bangla · 1.75× line-height',
  },
  {
    value: 'English + Bangla Mix',
    label: 'English + Bangla Mix',
    hint: 'Matches prompt & mixes cleanly',
  },
];

export const PROFILE_CODING_LANGUAGE_OPTIONS: ReadonlyArray<ProfileCodingLanguage> = [
  'C++20',
  'Python',
  'TypeScript / JS',
  'Java',
  'Auto',
];

export const PROFILE_EXPLANATION_STYLE_OPTIONS: ReadonlyArray<{
  value: ProfileExplanationStyle;
  label: string;
  hint: string;
}> = [
  {
    value: 'Concise & Exam-Focused',
    label: 'Concise & Exam-Focused',
    hint: 'High-yield bullet points, formulas & exam traps',
  },
  {
    value: 'Step-by-Step Worked Solutions',
    label: 'Step-by-Step Worked Solutions',
    hint: 'Clear numbered derivations & dry runs',
  },
  {
    value: 'Deep Conceptual & Intuition',
    label: 'Deep Conceptual & Intuition',
    hint: 'First-principles intuition, proofs & edge cases',
  },
];

export const DEFAULT_LEARNING_PROFILE: UserLearningProfile = {
  displayName: '',
  role: '',
  language: 'English + Bangla Mix',
  codingLanguage: 'Auto',
  explanationStyle: 'Step-by-Step Worked Solutions',
  answerStyle: DEFAULT_ANSWER_STYLE,
  customInstructions: '',
};

const LOCAL_LEARNING_PROFILE_KEY = 'flux_ai_learning_profile';

// Strips ASCII control characters except tab/newline/carriage-return (normalized)
const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function isProfileResponseLanguage(value: unknown): value is ProfileResponseLanguage {
  return (
    value === 'English' ||
    value === 'Bangla (বাংলা)' ||
    value === 'English + Bangla Mix'
  );
}

export function isProfileCodingLanguage(value: unknown): value is ProfileCodingLanguage {
  return (
    value === 'C++20' ||
    value === 'Python' ||
    value === 'TypeScript / JS' ||
    value === 'Java' ||
    value === 'Auto'
  );
}

export function isProfileExplanationStyle(value: unknown): value is ProfileExplanationStyle {
  return (
    value === 'Concise & Exam-Focused' ||
    value === 'Step-by-Step Worked Solutions' ||
    value === 'Deep Conceptual & Intuition'
  );
}

export function sanitizeSingleLineText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(CONTROL_CHAR_REGEX, '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

export function sanitizeCustomInstructions(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n/g, '\n')
    .replace(CONTROL_CHAR_REGEX, '')
    .trim()
    .slice(0, MAX_CUSTOM_INSTRUCTIONS_CHARS);
}

export function sanitizeLearningProfile(
  raw: Partial<UserLearningProfile> | Record<string, unknown> | null | undefined,
  fallback?: Partial<UserLearningProfile>
): UserLearningProfile {
  const base: UserLearningProfile = {
    ...DEFAULT_LEARNING_PROFILE,
    ...(fallback ?? {}),
  };
  if (!raw || typeof raw !== 'object') {
    return base;
  }
  const rec = raw as Record<string, unknown>;
  return {
    displayName:
      typeof rec.displayName === 'string'
        ? sanitizeSingleLineText(rec.displayName, MAX_DISPLAY_NAME_CHARS)
        : base.displayName,
    role:
      typeof rec.role === 'string'
        ? sanitizeSingleLineText(rec.role, MAX_ROLE_CHARS)
        : base.role,
    language: isProfileResponseLanguage(rec.language) ? rec.language : base.language,
    codingLanguage: isProfileCodingLanguage(rec.codingLanguage)
      ? rec.codingLanguage
      : base.codingLanguage,
    explanationStyle: isProfileExplanationStyle(rec.explanationStyle)
      ? rec.explanationStyle
      : base.explanationStyle,
    answerStyle: isAnswerStyle(rec.answerStyle) ? rec.answerStyle : base.answerStyle,
    customInstructions:
      typeof rec.customInstructions === 'string'
        ? sanitizeCustomInstructions(rec.customInstructions)
        : base.customInstructions,
    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : base.updatedAt,
  };
}

export function profileLanguageToPreferredLanguage(
  lang: ProfileResponseLanguage
): PreferredLanguageOption {
  if (lang === 'English') return 'en';
  if (lang === 'Bangla (বাংলা)') return 'bn';
  return 'auto';
}

export function preferredLanguageToProfileLanguage(
  lang: PreferredLanguageOption
): ProfileResponseLanguage {
  if (lang === 'en') return 'English';
  if (lang === 'bn') return 'Bangla (বাংলা)';
  return 'English + Bangla Mix';
}

export function toUserProfilePayload(
  profile: UserLearningProfile
): UserProfileRequestPayload {
  const cleanRole = sanitizeSingleLineText(profile.role, MAX_ROLE_CHARS);
  return {
    ...(cleanRole ? { role: cleanRole } : {}),
    language: profile.language,
    codingLanguage: profile.codingLanguage,
    explanationStyle: profile.explanationStyle,
    customInstructions: sanitizeCustomInstructions(profile.customInstructions),
  };
}

export function readLocalLearningProfile(
  fallbackLanguage?: PreferredLanguageOption
): UserLearningProfile {
  const fallbackProfile: UserLearningProfile = {
    ...DEFAULT_LEARNING_PROFILE,
    ...(fallbackLanguage
      ? { language: preferredLanguageToProfileLanguage(fallbackLanguage) }
      : {}),
  };
  try {
    const raw = localStorage.getItem(LOCAL_LEARNING_PROFILE_KEY);
    if (!raw) {
      return fallbackProfile;
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return sanitizeLearningProfile(parsed, fallbackProfile);
  } catch {
    return fallbackProfile;
  }
}

export function writeLocalLearningProfile(profile: UserLearningProfile): void {
  try {
    localStorage.setItem(
      LOCAL_LEARNING_PROFILE_KEY,
      JSON.stringify(sanitizeLearningProfile(profile))
    );
  } catch {
    // Ignore private-mode or storage quota errors.
  }
}

function isOfflineOrTransientError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  const msg = error instanceof Error ? error.message.toLowerCase() : '';
  return (
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    msg.includes('client is offline') ||
    msg.includes('failed to get document because the client is offline')
  );
}

function timestampToIso(value: unknown): string | undefined {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return undefined;
    }
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value;
  }
  return undefined;
}

/**
 * Loads the signed-in user's Learning Profile from Firestore `userProfiles/{uid}`
 * via client-side Firebase Web SDK.
 */
export async function loadUserLearningProfile(
  uid: string
): Promise<UserLearningProfile | null> {
  const path = `userProfiles/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'userProfiles', uid));
    if (!snap.exists()) {
      return null;
    }
    const data = snap.data() as Record<string, unknown>;
    return sanitizeLearningProfile({
      ...data,
      updatedAt: timestampToIso(data.updatedAt),
    });
  } catch (error) {
    if (isOfflineOrTransientError(error)) {
      console.warn('[Syntrax AI] Firestore temporarily offline while loading learning profile.');
      return null;
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Persists the signed-in user's Learning Profile to Firestore `userProfiles/{uid}`
 * via client-side Firebase Web SDK.
 */
export async function saveUserLearningProfile(
  uid: string,
  profile: Partial<UserLearningProfile>
): Promise<UserLearningProfile> {
  const clean = sanitizeLearningProfile(profile);
  const path = `userProfiles/${uid}`;
  const nowIso = new Date().toISOString();

  writeLocalLearningProfile({ ...clean, updatedAt: nowIso });

  try {
    await setDoc(
      doc(db, 'userProfiles', uid),
      {
        displayName: clean.displayName,
        role: clean.role,
        language: clean.language,
        codingLanguage: clean.codingLanguage,
        explanationStyle: clean.explanationStyle,
        answerStyle: clean.answerStyle,
        customInstructions: clean.customInstructions,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    return { ...clean, updatedAt: nowIso };
  } catch (error) {
    if (isOfflineOrTransientError(error)) {
      console.warn('[Syntrax AI] Firestore temporarily offline while saving learning profile.');
      return { ...clean, updatedAt: nowIso };
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Persists only the signed-in user's Answer style preference ('brief' | 'normal' | 'detailed')
 * to Firestore `userProfiles/{uid}` via client-side Firebase Web SDK.
 */
export async function saveUserAnswerStyle(
  uid: string,
  answerStyle: AnswerStyle
): Promise<AnswerStyle> {
  const cleanStyle: AnswerStyle = isAnswerStyle(answerStyle)
    ? answerStyle
    : DEFAULT_ANSWER_STYLE;
  const path = `userProfiles/${uid}`;

  try {
    await setDoc(
      doc(db, 'userProfiles', uid),
      {
        answerStyle: cleanStyle,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    return cleanStyle;
  } catch (error) {
    if (isOfflineOrTransientError(error)) {
      console.warn('[Syntrax AI] Firestore temporarily offline while saving answer style preference.');
      return cleanStyle;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
