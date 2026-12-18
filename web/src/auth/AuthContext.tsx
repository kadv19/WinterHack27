import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  signIn as amplifySignIn,
  signUp as amplifySignUp,
  signOut as amplifySignOut,
  getCurrentUser,
  fetchAuthSession,
} from "aws-amplify/auth";
import type { Role } from "@shared/contract";
import { configureAmplify, isMockMode } from "./amplify";
import { parseRole } from "./role";

export interface AuthUser {
  userId: string;
  email?: string;
  role: Role;
}

interface AuthContextValue {
  loading: boolean;
  user: AuthUser | null;
  token: string | null;
  isMock: boolean;
  signIn: (email: string, password: string, roleHint?: Role) => Promise<AuthUser>;
  signUp: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const MOCK_SESSION_KEY = "blanket_run_mock_session_v1";

function publishToken(token: string | null) {
  (globalThis as unknown as { __blanketRunToken?: string | null }).__blanketRunToken = token;
  window.dispatchEvent(new CustomEvent("blanket-run-token", { detail: token }));
}

function loadMockSession(): AuthUser | null {
  try {
    const raw = sessionStorage.getItem(MOCK_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthUser;
    if (!parsed?.userId || !parsed?.role) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveMockSession(user: AuthUser | null) {
  try {
    if (!user) sessionStorage.removeItem(MOCK_SESSION_KEY);
    else sessionStorage.setItem(MOCK_SESSION_KEY, JSON.stringify(user));
  } catch {
    // ignore
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isMock, setIsMock] = useState(isMockMode());

  const refresh = useCallback(async () => {
    const mock = isMockMode();
    setIsMock(mock);
    if (mock) {
      const s = loadMockSession();
      setUser(s);
      const t = s ? "mock-id-token" : null;
      setToken(t);
      publishToken(t);
      setLoading(false);
      return;
    }

    try {
      await configureAmplify();
      const current = await getCurrentUser();
      const session = await fetchAuthSession();
      const idToken = session.tokens?.idToken;
      const groups = (idToken?.payload["cognito:groups"] as unknown) ?? [];
      const role = parseRole(groups);
      if (!role) {
        setUser(null);
        setToken(null);
        publishToken(null);
        setLoading(false);
        return;
      }
      setUser({
        userId: current.userId,
        email: (idToken?.payload.email as string | undefined) ?? current.signInDetails?.loginId,
        role,
      });
      const t = idToken?.toString() ?? null;
      setToken(t);
      publishToken(t);
    } catch {
      setUser(null);
      setToken(null);
      publishToken(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const signIn = useCallback(async (email: string, password: string, roleHint?: Role): Promise<AuthUser> => {
    const mock = isMockMode();
    setIsMock(mock);
    if (mock) {
      const role = roleHint ?? "volunteer";
      const mockUser: AuthUser = {
        userId: `mock-${role}`,
        email: email || `${role}@example.org`,
        role,
      };
      saveMockSession(mockUser);
      setUser(mockUser);
      setToken("mock-id-token");
      publishToken("mock-id-token");
      return mockUser;
    }

    await configureAmplify();
    await amplifySignIn({ username: email, password });
    const current = await getCurrentUser();
    const session = await fetchAuthSession();
    const idToken = session.tokens?.idToken;
    const role = parseRole((idToken?.payload["cognito:groups"] as unknown) ?? []);
    if (!role) {
      await amplifySignOut();
      throw new Error("Your account has no role assigned. Ask an admin to add you to a Cognito group.");
    }
    const next: AuthUser = {
      userId: current.userId,
      email: (idToken?.payload.email as string | undefined) ?? email,
      role,
    };
    setUser(next);
    const t = idToken?.toString() ?? null;
    setToken(t);
    publishToken(t);
    return next;
  }, []);

  const signUp = useCallback(async (email: string, password: string) => {
    if (isMockMode()) {
      // Mock: sign-up is a no-op; user can sign in directly.
      return;
    }
    await configureAmplify();
    await amplifySignUp({
      username: email,
      password,
      options: { userAttributes: { email } },
    });
  }, []);

  const signOut = useCallback(async () => {
    if (isMockMode()) {
      saveMockSession(null);
      setUser(null);
      setToken(null);
      publishToken(null);
      return;
    }
    try {
      await amplifySignOut();
    } finally {
      setUser(null);
      setToken(null);
      publishToken(null);
    }
  }, []);

  const value = useMemo(
    () => ({ loading, user, token, isMock, signIn, signUp, signOut, refresh }),
    [loading, user, token, isMock, signIn, signUp, signOut, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
