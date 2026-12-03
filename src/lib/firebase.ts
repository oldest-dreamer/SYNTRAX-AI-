import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  signInAnonymously,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import type { PreferredLanguageOption } from '../../config/settings';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
const firestoreDatabaseId = firebaseConfig.firestoreDatabaseId;

function createFirestoreInstance(): Firestore {
  try {
    return initializeFirestore(
      app,
      { experimentalForceLongPolling: true },
      firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firestoreDatabaseId);
  }
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function isTransientOfflineError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code).toLowerCase()
      : '';
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();

  // Never mask Firestore permission / security rule denials as transient offline errors.
  if (code.includes('permission-denied') || msg.includes('missing or insufficient permissions')) {
    return false;
  }

  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    msg.includes('client is offline') ||
    msg.includes('offline') ||
    msg.includes('unavailable') ||
    msg.includes('network') ||
    msg.includes('failed to fetch')
  );
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('[Syntrax AI] Firestore initial connection check reported offline state (retrying via long polling).');
    }
  }
}

void testConnection();

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signInAsGuest(): Promise<User> {
  const credential = await signInAnonymously(auth);
  return credential.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export interface StoredUserProfilePreferences {
  displayName?: string;
  photoURL?: string;
  preferredLanguage: PreferredLanguageOption;
  onboardingCompleted?: boolean;
}

/**
 * Ensures the signed-in user has a profile document at users/{uid}.
 * Strictly adheres to firestore.rules: clients NEVER write the 'tier' field.
 */
export async function ensureUserProfileDocument(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);

  let exists = false;
  try {
    const snap = await getDoc(userRef);
    exists = snap.exists();
  } catch (error) {
    if (isTransientOfflineError(error)) {
      console.warn('[Syntrax AI] Firestore temporarily offline during profile check; skipping bootstrap.');
      return;
    }
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!exists) {
    const profile: StoredUserProfilePreferences = {
      preferredLanguage: 'auto',
    };

    if (user.displayName && user.displayName.trim().length > 0) {
      profile.displayName = user.displayName.trim().slice(0, 100);
    }
    if (user.photoURL && user.photoURL.trim().length > 0) {
      profile.photoURL = user.photoURL.trim().slice(0, 500);
    }

    try {
      await setDoc(userRef, {
        createdAt: serverTimestamp(),
        profile,
      });
    } catch (error) {
      if (isTransientOfflineError(error)) {
        console.warn('[Syntrax AI] Firestore temporarily offline during profile creation; will sync later.');
        return;
      }
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }
}

export async function loadUserProfilePreferences(
  uid: string
): Promise<StoredUserProfilePreferences | null> {
  const path = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      return null;
    }
    const data = snap.data() as { profile?: Partial<StoredUserProfilePreferences> };
    const profile = data.profile;
    if (!profile) {
      return null;
    }
    const lang = profile.preferredLanguage;
    const preferredLanguage: PreferredLanguageOption =
      lang === 'en' || lang === 'bn' || lang === 'auto' ? lang : 'auto';

    return {
      displayName: typeof profile.displayName === 'string' ? profile.displayName : undefined,
      photoURL: typeof profile.photoURL === 'string' ? profile.photoURL : undefined,
      preferredLanguage,
      onboardingCompleted:
        typeof profile.onboardingCompleted === 'boolean'
          ? profile.onboardingCompleted
          : undefined,
    };
  } catch (error) {
    if (isTransientOfflineError(error)) {
      console.warn('[Syntrax AI] Firestore temporarily offline while loading profile preferences; using local preferences.');
      return null;
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveUserProfilePreferences(
  user: User,
  prefs: {
    displayName?: string;
    preferredLanguage: PreferredLanguageOption;
    onboardingCompleted?: boolean;
  }
): Promise<void> {
  const path = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);

  const profile: StoredUserProfilePreferences = {
    preferredLanguage: prefs.preferredLanguage,
  };

  const trimmedName = prefs.displayName?.trim();
  if (trimmedName) {
    profile.displayName = trimmedName.slice(0, 100);
  } else if (user.displayName && user.displayName.trim().length > 0) {
    profile.displayName = user.displayName.trim().slice(0, 100);
  }

  if (user.photoURL && user.photoURL.trim().length > 0) {
    profile.photoURL = user.photoURL.trim().slice(0, 500);
  }

  if (typeof prefs.onboardingCompleted === 'boolean') {
    profile.onboardingCompleted = prefs.onboardingCompleted;
  }

  let exists = false;
  try {
    const snap = await getDoc(userRef);
    exists = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!exists) {
    try {
      await setDoc(userRef, {
        createdAt: serverTimestamp(),
        profile,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
    return;
  }

  try {
    await updateDoc(userRef, { profile });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface CodeforcesProgressData {
  defaultHandle: string;
  solvedProblemIds: string[];
  weeklyGoal: number;
  weeklySolvedIds: string[];
  weekKey: string;
}

export async function loadCodeforcesProgressFromFirestore(
  uid: string
): Promise<CodeforcesProgressData | null> {
  const path = `codeforcesProgress/${uid}`;
  const progressRef = doc(db, 'codeforcesProgress', uid);

  try {
    const snap = await getDoc(progressRef);
    if (!snap.exists()) {
      return null;
    }
    const data = snap.data() as Partial<CodeforcesProgressData>;
    return {
      defaultHandle: typeof data.defaultHandle === 'string' ? data.defaultHandle.slice(0, 24) : '',
      solvedProblemIds: Array.isArray(data.solvedProblemIds)
        ? data.solvedProblemIds.filter((x): x is string => typeof x === 'string').slice(0, 200)
        : [],
      weeklyGoal:
        typeof data.weeklyGoal === 'number' && Number.isFinite(data.weeklyGoal)
          ? Math.max(1, Math.min(100, Math.round(data.weeklyGoal)))
          : 7,
      weeklySolvedIds: Array.isArray(data.weeklySolvedIds)
        ? data.weeklySolvedIds.filter((x): x is string => typeof x === 'string').slice(0, 200)
        : [],
      weekKey: typeof data.weekKey === 'string' ? data.weekKey : '',
    };
  } catch (error) {
    if (isTransientOfflineError(error)) {
      console.warn('[Syntrax AI] Firestore temporarily offline while loading Codeforces progress; using local progress.');
      return null;
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCodeforcesProgressToFirestore(
  uid: string,
  progress: CodeforcesProgressData
): Promise<void> {
  const path = `codeforcesProgress/${uid}`;
  const progressRef = doc(db, 'codeforcesProgress', uid);

  const payload = {
    defaultHandle: progress.defaultHandle.trim().slice(0, 24),
    solvedProblemIds: progress.solvedProblemIds.slice(0, 200),
    weeklyGoal: Math.max(1, Math.min(100, Math.round(progress.weeklyGoal))),
    weeklySolvedIds: progress.weeklySolvedIds.slice(0, 200),
    weekKey: progress.weekKey,
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(progressRef, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}


