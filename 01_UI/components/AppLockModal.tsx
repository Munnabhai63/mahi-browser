import type React from 'react';
import { useState } from 'react';
import { KeyRound, ArrowRight } from 'lucide-react';
import { useSettingsStore } from '../stores/useSettingsStore.js';
import { BrandLogo } from './BrandLogo.js';

export const AppLockModal: React.FC = () => {
  const { isLocked, unlockApp } = useSettingsStore();
  const [pin, setPin] = useState('');
  const [loading, setLoading] = useState(false);

  if (!isLocked) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin) return;
    setLoading(true);
    const success = await unlockApp(pin);
    setLoading(false);
    if (!success) {
      setPin('');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 dark:bg-slate-950/90 backdrop-blur-md select-none">
      <div className="bg-white dark:bg-slate-900 w-full max-w-sm rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 p-8 text-center animate-in fade-in zoom-in-95 duration-200">
        <BrandLogo variant="icon" className="w-16 h-16 rounded-2xl mx-auto shadow-lg shadow-emerald-600/15 dark:shadow-red-900/40 mb-6 shrink-0" />

        <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-wide">MAHI BROWSER</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-6">Application is locked. Enter your PIN to continue.</p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="relative">
            <KeyRound className="w-5 h-5 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
            <input
              type="password"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Enter PIN..."
              maxLength={12}
              className="w-full pl-11 pr-4 py-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-center tracking-widest text-lg font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-600 focus:outline-none focus:border-emerald-500 transition-colors"
            />
          </div>

          <button
            type="submit"
            disabled={loading || !pin}
            className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold rounded-xl shadow-lg shadow-emerald-600/20 flex items-center justify-center space-x-2 transition-all active:scale-98"
          >
            <span>{loading ? 'Verifying...' : 'Unlock Workspace'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
