import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  ensureUserProfileDocument,
  signInWithGoogle,
  signOutUser,
} from '../lib/firebase';
import {
  buildGuestUsageState,
  fetchGuestStatus,
  getInitialGuestUsageState,
  getOrCreateGuestId,
  writeLocalGuestUsedCount,
  type GuestUsageState,
} from '../lib/guestSession';

export interface AuthContextValue {
  user: User | null;
  loading: boolean;
  isGuest: boolean;
  guestId: string;
  guestUsage: GuestUsageState;
  authActionPending: 'google' | 'guest' | 'signout' | null;
  authError: string | null;
  clearAuthError: () => void;
  handleGoogleSignIn: () => Promise<void>;
  handleGuestSignIn: () => Promise<void>;
  enterGuestMode: () => void;
  exitGuestMode: () => void;
  syncGuestUsage: (next: Partial<GuestUsageState>) => void;
  refreshGuestStatus: () => Promise<GuestUsageState>;
  handleSignOut: () => Promise<void>;
  getVerifiedIdToken: () => Promise<string | null>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function formatAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';

  if (code === 'auth/unauthorized-domain') {
    const currentHost =
      typeof window !== 'undefined' && window.location?.host
        ? window.location.host
        : 'this domain';
    return `Sign-in is blocked because "${currentHost}" is not yet authorized in Firebase. Add "${currentHost}" in Firebase Console → Authentication → Settings → Authorized domains, then retry.`;
  }
  if (code === 'auth/network-request-failed') {
    return 'Unable to reach sign-in servers. Check your internet connection and try again.';
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Sign-in window was closed before completion.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Browser blocked the sign-in popup. Please allow popups for this site and try again.';
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Authentication failed. Please try again.';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isGuest, setIsGuest] = useState(false);
  const [guestId] = useState<string>(() => getOrCreateGuestId());
  const [guestUsage, setGuestUsage] = useState<GuestUsageState>(() =>
    getInitialGuestUsageState()
  );
  const [authActionPending, setAuthActionPending] = useState<
    'google' | 'guest' | 'signout' | null
  >(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const refreshGuestStatus = useCallback(async (): Promise<GuestUsageState> => {
    const status = await fetchGuestStatus(guestId);
    setGuestUsage(status);
    return status;
  }, [guestId]);

  // Sync guest counter with server GET /api/guest/status on load so refreshing cannot bypass 20-message lockout
  useEffect(() => {
    void refreshGuestStatus();
  }, [refreshGuestStatus]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      // Ephemeral Guest Mode NEVER uses Firebase Anonymous Auth or Firestore.
      // If a legacy anonymous Firebase session exists in browser storage, sign it out cleanly.
      if (nextUser?.isAnonymous) {
        setUser(null);
        setLoading(false);
        void signOutUser().catch(() => {});
        return;
      }

      setUser(nextUser);
      setLoading(false);

      if (nextUser) {
        // Real Google sign-in immediately clears Guest Mode and any guest lockout
        setIsGuest(false);
        setAuthError(null);
        void ensureUserProfileDocument(nextUser).catch((err) => {
          console.warn('[Syntrax AI] Profile bootstrap warning:', err);
        });
      }
    });

    return () => unsubscribe();
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  const syncGuestUsage = useCallback((next: Partial<GuestUsageState>) => {
    setGuestUsage((prev) => {
      const nextUsed =
        typeof next.used === 'number' && Number.isFinite(next.used)
          ? Math.max(prev.used, next.used)
          : prev.used;
      const nextLimit =
        typeof next.limit === 'number' && Number.isFinite(next.limit)
          ? next.limit
          : prev.limit;
      const computed = buildGuestUsageState(nextUsed, nextLimit);
      writeLocalGuestUsedCount(computed.used);
      return computed;
    });
  }, []);

  const enterGuestMode = useCallback(() => {
    setAuthError(null);
    if (!user) {
      setIsGuest(true);
      void refreshGuestStatus();
    }
  }, [user, refreshGuestStatus]);

  const exitGuestMode = useCallback(() => {
    setIsGuest(false);
  }, []);

  const handleGoogleSignIn = useCallback(async () => {
    setAuthError(null);
    setAuthActionPending('google');
    try {
      await signInWithGoogle();
    } catch (error) {
      setAuthError(formatAuthError(error));
    } finally {
      setAuthActionPending(null);
    }
  }, []);

  // Kept for backwards compatibility — strictly enters in-memory Ephemeral Guest Mode (zero Firebase/Firestore)
  const handleGuestSignIn = useCallback(async () => {
    setAuthError(null);
    setIsGuest(true);
    await refreshGuestStatus();
  }, [refreshGuestStatus]);

  const handleSignOut = useCallback(async () => {
    setAuthError(null);
    setAuthActionPending('signout');
    try {
      setIsGuest(false);
      await signOutUser();
      await refreshGuestStatus();
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Unable to sign out.');
    } finally {
      setAuthActionPending(null);
    }
  }, [refreshGuestStatus]);

  const getVerifiedIdToken = useCallback(async (): Promise<string | null> => {
    if (!auth.currentUser || auth.currentUser.isAnonymous) {
      return null;
    }
    return auth.currentUser.getIdToken();
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      isGuest: !user && isGuest,
      guestId,
      guestUsage,
      authActionPending,
      authError,
      clearAuthError,
      handleGoogleSignIn,
      handleGuestSignIn,
      enterGuestMode,
      exitGuestMode,
      syncGuestUsage,
      refreshGuestStatus,
      handleSignOut,
      getVerifiedIdToken,
    }),
    [
      user,
      loading,
      isGuest,
      guestId,
      guestUsage,
      authActionPending,
      authError,
      clearAuthError,
      handleGoogleSignIn,
      handleGuestSignIn,
      enterGuestMode,
      exitGuestMode,
      syncGuestUsage,
      refreshGuestStatus,
      handleSignOut,
      getVerifiedIdToken,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
