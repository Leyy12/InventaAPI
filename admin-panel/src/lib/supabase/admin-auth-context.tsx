"use client";

import React, { createContext, useContext, useEffect, useState } from 'react';
import { onIdTokenChanged, User } from '@/lib/supabase-auth';
import { doc, getDocFromServer as readUserDocument, DataError } from '@/lib/data/data-client';
import { auth, db } from './config';
import { useRouter } from 'next/navigation';
import { createAuthSession, createLogoutAction, profileRole, type AuthStatus, type LogoutResult } from '../../../../services/auth-navigation';

interface AdminUser { uid: string; email: string; fullName: string; role: string; plan: string; businessName: string }
interface AdminAuthContextType {
  user: User | null; adminUser: AdminUser | null; loading: boolean; logout: () => Promise<LogoutResult>;
  authStatus: AuthStatus; logoutError: string | null; logoutBusy: boolean; retryVerification: () => void;
  /** Password accepted, second step (email or app code) not done yet: the login page is still working. */
  mfaPending: boolean;
}
const AdminAuthContext = createContext<AdminAuthContextType>({ user: null, adminUser: null, loading: true,
  authStatus: 'initializing', logoutError: null, logoutBusy: false, retryVerification: () => {}, logout: async () => ({ ok: false }), mfaPending: false });
export const useAdminAuth = () => useContext(AdminAuthContext);

export const AdminAuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [adminUser, setAdminUser] = useState<AdminUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [authStatus, setAuthStatus] = useState<AuthStatus>('initializing');
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [mfaPending, setMfaPending] = useState(false);
  const router = useRouter();
  const sessionGate = React.useRef<ReturnType<typeof createAuthSession<User, AdminUser>> | null>(null);
  const logoutAction = React.useRef<(() => Promise<LogoutResult>) | null>(null);
  const logout = async () => logoutAction.current ? logoutAction.current() : { ok: false };
  const retryVerification = () => { void sessionGate.current?.retry(async () => {
    await auth.authStateReady(); return auth.currentUser;
  }); };

  useEffect(() => {
    // Profile read that also notes whether the password was accepted but the sign-in code
    // (email or app) is still missing: the login page is then asking for it, not "denied".
    const getDocFromServer: typeof readUserDocument = async (...args) => {
      try { const snapshot = await readUserDocument(...args); setMfaPending(false); return snapshot; }
      catch (error) {
        setMfaPending(error instanceof DataError && (error.code === 'mfa-enrollment-required' || error.code === 'mfa-required'));
        throw error;
      }
    };
    const gate = createAuthSession<User, AdminUser>({
      readProfile: async (currentUser, forceRefresh) => {
        // Token refresh and role read share one bounded/generation-checked attempt.
        // Observer events must not force another token event in a refresh loop.
        await currentUser.getIdToken(forceRefresh);
        let snapshot;
        try { snapshot = await getDocFromServer(doc(db, 'users', currentUser.uid)); }
        catch (error) {
          // Admin without two-factor sign-in yet: not an admin session; the login page sets it up.
          if (error instanceof DataError && (error.code === 'mfa-enrollment-required' || error.code === 'mfa-required')) return null;
          throw error;
        }
        const profile = snapshot.exists() ? snapshot.data() : null;
        if (profileRole(profile) !== 'admin') return null;
        return { ...profile, uid: currentUser.uid, email: currentUser.email || '',
          fullName: profile?.fullName || currentUser.displayName || 'Admin',
          role: profile?.role, plan: profile?.plan || 'Unlimited', businessName: profile?.businessName || 'InventaAPI' } as AdminUser;
      },
      publish: state => { if (!state.user) setMfaPending(false); setUser(state.user); setAdminUser(state.profile); setLoading(state.loading); setAuthStatus(state.status); },
      rejected: () => { router.replace('/login'); },
    });
    sessionGate.current = gate;
    logoutAction.current = createLogoutAction({ currentUser: () => auth.currentUser,
      signOut: () => auth.signOut(), active: () => sessionGate.current === gate,
      changed: (busy, error) => { setLogoutBusy(busy); setLogoutError(error); },
      completed: () => { gate.invalidate(); router.replace('/login'); } });
    const unsubscribe = onIdTokenChanged(auth, currentUser => { void gate.accept(currentUser); },
      error => { gate.failure(auth.currentUser, error); });
    return () => {
      unsubscribe(); gate.stop();
      if (sessionGate.current === gate) { sessionGate.current = null; logoutAction.current = null; }
    };
  }, [router]);
  return <AdminAuthContext.Provider value={{ user, adminUser, loading, logout, authStatus, logoutError, logoutBusy, retryVerification, mfaPending }}>{children}</AdminAuthContext.Provider>;
};
