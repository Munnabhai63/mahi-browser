import type React from 'react';
import { useState, useEffect } from 'react';
import { RefreshCw, AlertTriangle, DownloadCloud } from 'lucide-react';
import type { UpdateStatusEvent } from '../../10_CONFIG/shared/types/updater.js';
import { BrandLogo } from './BrandLogo.js';

let sessionDismissed = false;

export const UpdateModal: React.FC = () => {
  const [status, setStatus] = useState<UpdateStatusEvent | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [activeProfilesWarning, setActiveProfilesWarning] = useState<string[] | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);

  useEffect(() => {
    if (window.mahiAPI) {
      window.mahiAPI.getUpdateStatus().then((s) => {
        if (s && (s.state === 'DOWNLOADED' || s.state === 'DOWNLOADING') && !sessionDismissed) {
          setStatus(s);
          setIsOpen(true);
        }
      });

      const unsubscribe = window.mahiAPI.onUpdateStatusChanged((newStatus) => {
        if (!sessionDismissed) {
          setStatus(newStatus);
          if (newStatus.state === 'DOWNLOADED' || newStatus.state === 'DOWNLOADING') {
            setIsOpen(true);
          }
        }
      });

      return () => {
        unsubscribe();
      };
    }
  }, []);

  if (!isOpen || sessionDismissed || !status) {
    return null;
  }

  if (status.state !== 'DOWNLOADED' && status.state !== 'DOWNLOADING') {
    return null;
  }

  const handleUpdateAndRestart = async (force = false) => {
    setIsUpdating(true);
    setInstallError(null);
    try {
      const res = await window.mahiAPI.installUpdate({ force });
      if (!res.success && res.reason === 'PROFILES_ACTIVE') {
        setActiveProfilesWarning(res.activeProfiles || ['Active profiles running']);
        setIsUpdating(false);
        return;
      }
      if (!res.success) {
        setInstallError(res.error || 'Unable to apply update automatically. Please restart MAHI Browser.');
      }
    } catch (err) {
      setInstallError('Unable to apply update automatically. Please restart MAHI Browser.');
      console.debug('[UpdateModal] installUpdate failed', err);
    } finally {
      setIsUpdating(false);
    }
  };

  const handleLater = () => {
    sessionDismissed = true;
    setInstallError(null);
    setIsOpen(false);
  };

  const versionText = status.availableVersion ? `v${status.availableVersion}` : '';

  return (
    <div
      role="dialog"
      aria-labelledby="update-dialog-title"
      aria-describedby="update-dialog-desc"
      className="fixed bottom-6 right-6 z-50 animate-in fade-in slide-in-from-bottom-4 duration-300 pointer-events-auto"
    >
      <div className="w-[420px] bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-teal-500/50 rounded-2xl p-5 shadow-2xl text-slate-800 dark:text-slate-100 space-y-4">
        {/* Downloading State */}
        {status.state === 'DOWNLOADING' && (
          <div className="space-y-3">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-teal-500/20 border border-emerald-200 dark:border-teal-500/40 flex items-center justify-center text-emerald-600 dark:text-teal-400 shrink-0">
                <DownloadCloud size={20} className="animate-pulse" />
              </div>
              <div className="flex-1 min-w-0">
                <h4 id="update-dialog-title" className="text-sm font-bold text-slate-900 dark:text-white tracking-wide">
                  Downloading Update {versionText}
                </h4>
                <p id="update-dialog-desc" className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  Verified background download in progress...
                </p>
              </div>
            </div>

            {status.progress && (
              <div className="space-y-1.5">
                <div className="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden border border-slate-200 dark:border-slate-700">
                  <div
                    className="h-full bg-emerald-600 transition-all duration-300 rounded-full"
                    style={{ width: `${Math.min(100, status.progress.percent)}%` }}
                  />
                </div>
                <div className="flex justify-between text-[0.6875rem] text-slate-500 dark:text-slate-400">
                  <span>{status.progress.percent}%</span>
                  <span>
                    {(status.progress.bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Downloaded State */}
        {status.state === 'DOWNLOADED' && (
          <div className="space-y-3">
            <div className="flex items-start gap-3.5">
              <BrandLogo variant="mark" className="w-10 h-10 rounded-xl shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between">
                  <h4 id="update-dialog-title" className="text-sm font-bold text-slate-900 dark:text-white tracking-wide">
                    MAHI BROWSER Update Ready
                  </h4>
                  <span className="text-[0.625rem] px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-teal-500/20 text-emerald-700 dark:text-teal-300 border border-emerald-200 dark:border-teal-500/30 font-mono">
                    {versionText}
                  </span>
                </div>
                <p id="update-dialog-desc" className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed font-medium">
                  Verified release package is downloaded and ready to install.
                </p>
                {status.releaseNotes && (
                  <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400 mt-1 line-clamp-2 italic">
                    "{status.releaseNotes}"
                  </p>
                )}
              </div>
            </div>

            {/* Active Profiles Warning */}
            {activeProfilesWarning && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/40 text-amber-800 dark:text-amber-200 text-xs space-y-1.5">
                <div className="flex items-center gap-2 font-semibold">
                  <AlertTriangle size={15} className="text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>Active Browser Profiles Detected</span>
                </div>
                <p className="text-[0.6875rem] text-amber-700 dark:text-amber-200/90 leading-tight">
                  Running: {activeProfilesWarning.join(', ')}. Please save tabs and close profiles, or choose Force Restart.
                </p>
              </div>
            )}

            {/* Install Error Notice */}
            {installError && (
              <div role="alert" className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/40 text-rose-700 dark:text-rose-200 text-xs">
                {installError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
              <button
                type="button"
                id="update-btn-later"
                onClick={handleLater}
                className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition active:scale-95"
              >
                Later
              </button>

              {activeProfilesWarning ? (
                <button
                  type="button"
                  id="update-btn-force-restart"
                  disabled={isUpdating}
                  onClick={() => handleUpdateAndRestart(true)}
                  className="px-4 py-1.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-white flex items-center gap-1.5 transition shadow-xs active:scale-95 disabled:opacity-50"
                >
                  <AlertTriangle size={13} />
                  Force Update &amp; Restart
                </button>
              ) : (
                <button
                  type="button"
                  id="update-btn-restart"
                  disabled={isUpdating}
                  onClick={() => handleUpdateAndRestart(false)}
                  className="px-4 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1.5 transition shadow-xs active:scale-95 disabled:opacity-50"
                >
                  <RefreshCw size={13} className={isUpdating ? 'animate-spin' : ''} />
                  Update &amp; Restart
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
