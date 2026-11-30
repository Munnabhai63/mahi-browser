import type React from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';

export type ConfirmModalVariant = 'danger' | 'warning' | 'primary';

export interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  message: string;
  subtitle?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  isDestructive?: boolean;
  confirmVariant?: ConfirmModalVariant;
  isPending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Shared confirmation modal across desktop and web management surfaces.
 * Supports legacy `isDestructive` and web `confirmVariant` + `isPending` props uniformly.
 */
export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  isOpen,
  title,
  message,
  subtitle,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  isDestructive = false,
  confirmVariant,
  isPending = false,
  onConfirm,
  onCancel,
}) => {
  if (!isOpen) return null;

  const resolvedVariant: ConfirmModalVariant =
    confirmVariant ?? (isDestructive ? 'danger' : 'primary');

  const iconToneClass =
    resolvedVariant === 'danger'
      ? 'bg-rose-500/10 border border-rose-500/20 text-rose-500'
      : resolvedVariant === 'warning'
      ? 'bg-amber-500/10 border border-amber-500/20 text-amber-500'
      : 'bg-teal-500/10 border border-teal-500/20 text-teal-600 dark:text-teal-400';

  const confirmButtonClass =
    resolvedVariant === 'danger'
      ? 'bg-rose-600 hover:bg-rose-500 shadow-rose-600/20'
      : resolvedVariant === 'warning'
      ? 'bg-amber-600 hover:bg-amber-500 shadow-amber-600/20'
      : 'bg-teal-600 hover:bg-teal-500 shadow-teal-600/20';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4 select-none">
      <div className="bg-white dark:bg-slate-900 w-full max-w-md rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 animate-in fade-in zoom-in-95 duration-150">
        <div className="flex items-start space-x-4">
          <div className={`p-3 rounded-xl flex-shrink-0 ${iconToneClass}`}>
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">{title}</h3>
            {subtitle && (
              <p className="text-[11px] font-semibold text-slate-400 mt-0.5">{subtitle}</p>
            )}
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">{message}</p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isPending}
            className="text-slate-400 hover:text-slate-200 disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex items-center justify-end space-x-3 mt-6">
          <button
            type="button"
            onClick={onCancel}
            disabled={isPending}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isPending}
            className={`px-4 py-2 text-xs font-semibold rounded-lg text-white transition-all shadow-sm active:scale-95 flex items-center space-x-1.5 disabled:opacity-50 ${confirmButtonClass}`}
          >
            {isPending ? (
              <span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full" />
            ) : resolvedVariant === 'danger' ? (
              <Trash2 className="w-3.5 h-3.5" />
            ) : null}
            <span>{isPending ? 'Processing...' : confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
