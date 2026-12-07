"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from 'react';
import { useAdminAuth } from '@/lib/supabase/admin-auth-context';
import { navigationDecision, profileRole, authScreen } from '../../../../services/auth-navigation';
import AdminSidebar from "./AdminSidebar";
import AdminNavbar from "./AdminNavbar";

export default function AdminLayoutWrapper({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, adminUser, loading, authStatus, logoutError, logoutBusy, logout, retryVerification, mfaPending } = useAdminAuth();
  const role = user ? profileRole(adminUser) : null;
  const screen = authScreen(authStatus);
  const destination = navigationDecision({ app: 'admin', path: pathname, initializing: screen !== 'ready', role });
  useEffect(() => { if (destination) router.replace(destination); }, [destination, router]);
  const logoutNotice = logoutError && <div role="alert">
    <p>{logoutError}</p>
    <button disabled={logoutBusy} onClick={() => { void logout(); }}>Retry logout</button>
  </div>;
  if (screen === 'retry') return <div role="alert">
    <p>We couldn&apos;t verify your account right now. Please try again.</p>
    <button onClick={retryVerification}>Retry verification</button>
    {logoutNotice}
  </div>;
  if (loading || destination || (pathname !== '/login' && role !== 'admin')) return <p role="status">Checking session…</p>;
  
  // Public routes that should not show sidebar/navbar
  const isPublicRoute = pathname === "/login";

  // If public route (e.g., /login), render children without layout chrome
  if (isPublicRoute) {
    return <>
      {/* While the login page asks for the sign-in code, the account is not "denied" yet. */}
      {(authStatus === 'invalid' || (authStatus === 'denied' && !mfaPending)) && <p role="alert"
        className="fixed top-0 inset-x-0 z-50 flex items-center justify-center gap-3 bg-red-950/90 px-4 py-2 text-sm text-red-100">
        {authStatus === 'invalid' ? 'Your session ended. Please sign in again.' : 'This account does not have admin access.'}
        <button className="underline font-medium" disabled={logoutBusy} onClick={() => { void logout(); }}>Sign out</button></p>}
      {logoutNotice}{children}</>;
  }

  // Otherwise, render full admin dashboard layout with sidebar and navbar
  return (
    <div className="flex h-screen overflow-hidden">
      <AdminSidebar />
      <div className="flex-1 flex flex-col overflow-hidden relative z-10">
        <AdminNavbar />
        <main className="flex-1 overflow-y-auto p-4 custom-scrollbar">
          {logoutNotice}
          {children}
        </main>
      </div>
    </div>
  );
}
