"use client";
import { Settings2 } from "lucide-react";
import SettingsTabs from "@/components/layout/SettingsTabs";
import TwoFactorSettings from "@/components/auth/TwoFactorSettings";
import SecurityLog from "@/components/auth/SecurityLog";

export default function SecurityPage() {
  return (
    <div className="w-full px-6 max-sm:px-0 lg:px-8 space-y-8 pb-10">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-white mb-2 flex items-center gap-3">
          <Settings2 className="w-8 h-8 text-indigo-400" />
          Settings
        </h1>
        <p className="text-slate-400">Protect your account and review its security activity.</p>
      </div>
      <SettingsTabs />
      <TwoFactorSettings />
      <SecurityLog onSignedOut={() => window.location.replace("/login")} />
    </div>
  );
}
