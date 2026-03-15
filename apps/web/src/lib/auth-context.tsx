'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { apiFetch } from './api-client';
import type { User } from './types';

// ── Types ────────────────────────────────────────────────────────

interface AuthState {
  /** Current user, or null if logged out / not yet loaded */
  user: User | null;
  /** True while the initial /me fetch is in-flight */
  loading: boolean;
  /** Refetch user from the API */
  refresh: () => Promise<void>;
  /** Clear local auth state (does not call the server) */
  logout: () => void;
}

// ── Context ──────────────────────────────────────────────────────

const AuthContext = createContext<AuthState | null>(null);

// ── Hook ─────────────────────────────────────────────────────────

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an <AuthProvider>');
  }
  return ctx;
}

// ── Provider ─────────────────────────────────────────────────────

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<User>('/auth/me');
    if (res.ok) {
      setUser(res.data);
    } else {
      // Not authenticated or error -- treat as logged out
      setUser(null);
    }
    setLoading(false);
  }, []);

  const logout = useCallback(() => {
    setUser(null);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <AuthContext.Provider value={{ user, loading, refresh, logout }}>
      {children}
    </AuthContext.Provider>
  );
}
