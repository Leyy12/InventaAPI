"use client";

import { useState } from "react";
import { useAuth } from "@/lib/supabase/auth-context";
import { withRecentMfa, MFA_REAUTH_REQUIRED } from "@/lib/supabase-auth";
import { Shield, Trash2, AlertTriangle } from "lucide-react";
import SettingsTabs from "@/components/layout/SettingsTabs";

export default function PrivacySettingsPage() {
  const { user, logout, confirmAccountDeletion } = useAuth();
  const [deleting, setDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);


  const handleDeleteAccount = async () => {
    if (!user) return;
    setDeleting(true);
    
    try {
      const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5002';
      // Two-factor accounts are asked for their authenticator code again first.
      const response = await withRecentMfa(async () => fetch(`${base}/api/v1/account/deletion`, { method: 'POST',
        headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }), cache: 'no-store' }));
      const result = await response.json();
      if (result?.code === MFA_REAUTH_REQUIRED) {
        alert('Your account was not deleted. Deleting it needs the code from your authenticator app.');
        setDeleting(false);
        return;
      }
      if (!response.ok) throw new Error('Deletion was not confirmed.');
      if (!result.deleted) {
        alert(result.message || 'Access is disabled; cleanup needs a retry or support.');
        setDeleting(false);
        return;
      }
      confirmAccountDeletion();
      alert("Account access and sign-in have been deleted. Required payment audit records are retained.");
      await logout();
      
    } catch (error) {
      console.error("Error deleting account:", error);
      alert("Failed to initiate account deletion. Please contact support.");
      setDeleting(false);
    }
  };

  return (
    <div className="w-full px-6 max-sm:px-0 lg:px-8 space-y-6 pb-10">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-white mb-2 flex items-center gap-3">
          <Shield className="w-8 h-8 text-indigo-400" />
          Settings
        </h1>
        <p className="text-slate-400">Privacy &amp; data: manage your data in compliance with the Data Privacy Act of 2012</p>
      </div>
      <SettingsTabs />

      <div className="grid grid-cols-1 gap-6 mt-8 max-w-2xl">

        {/* Delete Account Section */}
        <div className="glass-card rounded-xl p-8 border border-red-500/20 bg-red-500/5">
          <div className="flex items-center gap-4 mb-4">
            <div className="w-12 h-12 rounded-xl bg-red-500/10 border border-red-500/20 flex items-center justify-center">
              <Trash2 className="w-6 h-6 text-red-400" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-white">Delete My Account</h2>
              <p className="text-sm text-red-400/80">Delete account access and sign-in</p>
            </div>
          </div>
          
          <p className="text-slate-300 mb-6 text-sm leading-relaxed">
            Confirming deletion disables API access before cleanup, revokes keys, and deletes your sign-in. Payment history and a minimal account deletion record are retained for audit. If cleanup is incomplete, access stays disabled and support can resume it.
          </p>

          {!showDeleteConfirm ? (
            <button
              onClick={() => setShowDeleteConfirm(true)}
              className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg bg-slate-800 hover:bg-red-500/20 text-red-400 hover:text-red-300 border border-red-500/30 transition-colors"
            >
              <Trash2 className="w-5 h-5" />
              Request Account Deletion
            </button>
          ) : (
            <div className="p-4 rounded-lg bg-slate-900 border border-red-500/30 space-y-4">
              <div className="flex items-start gap-3 text-red-400">
                <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                <p className="text-sm">
                  Are you absolutely sure? This action cannot be undone. All API integrations using your keys will immediately stop working.
                </p>
              </div>
              <div className="flex gap-3">
                <button
                  onClick={handleDeleteAccount}
                  disabled={deleting}
                  className="flex-1 px-4 py-2 bg-red-500 hover:bg-red-600 text-white rounded-lg font-medium text-sm transition-colors disabled:opacity-50"
                >
                  {deleting ? "Deleting..." : "Yes, Delete Account"}
                </button>
                <button
                  onClick={() => setShowDeleteConfirm(false)}
                  disabled={deleting}
                  className="flex-1 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg font-medium text-sm transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
