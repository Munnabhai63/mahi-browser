import type React from 'react';
import { useEffect, useState } from 'react';
import { CheckCircle2, LifeBuoy, Mail, MessageCircle, Send, X } from 'lucide-react';
import { CONTACT_CONFIG, buildWhatsAppLink } from '../../10_CONFIG/contact-config.js';
import { useAccountStore } from '../stores/useAccountStore.js';
import { useReviewRewardStore } from '../stores/useReviewRewardStore.js';
import { useToastStore } from '../stores/useToastStore.js';

const SUPPORT_TOPICS = [
  'Bug / Crash Report',
  'Proxy / Fingerprint Issue',
  'Performance / Stability',
  'Billing / License Help',
  'Feature Request / Feedback',
] as const;

export const SupportFeedbackModal: React.FC = () => {
  const { isSupportModalOpen, supportInitialSubject, closeSupportModal } = useReviewRewardStore();
  const { accountSession, planLimits } = useAccountStore();
  const { showToast } = useToastStore();

  const [topic, setTopic] = useState<string>(SUPPORT_TOPICS[0]);
  const [email, setEmail] = useState<string>('');
  const [details, setDetails] = useState<string>('');
  const [includeDiagnostics, setIncludeDiagnostics] = useState<boolean>(true);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submittedTicket, setSubmittedTicket] = useState<{
    ticketRef?: string;
    reply?: string;
  } | null>(null);

  useEffect(() => {
    if (!isSupportModalOpen) return;
    setEmail(accountSession?.email || '');
    setDetails('');
    setErrorMsg(null);
    setSubmittedTicket(null);
    if (supportInitialSubject) {
      setTopic(SUPPORT_TOPICS[0]);
    }
  }, [isSupportModalOpen, accountSession?.email, supportInitialSubject]);

  useEffect(() => {
    if (!isSupportModalOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeSupportModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSupportModalOpen, closeSupportModal]);

  if (!isSupportModalOpen) return null;

  const openExternal = async (url: string) => {
    try {
      await window.mahiAPI?.openExternalUrl?.(url);
    } catch {
      showToast({
        type: 'error',
        title: 'Unable to open link',
        message: 'Please copy the support contact details manually.',
      });
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedDetails = details.trim();
    if (trimmedDetails.length < 8) {
      setErrorMsg('Please describe the issue or feedback (at least 8 characters).');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    let diagnosticNote = '';
    if (includeDiagnostics) {
      try {
        const diag = await window.mahiAPI?.getDiagnostics?.();
        if (diag) {
          diagnosticNote = `\n\n[Diagnostics] v${diag.version} | ${diag.platform}/${diag.arch} | Electron ${diag.electron}`;
        }
      } catch {
        // Skip optional diagnostics if unavailable
      }
    }

    const composedMessage = `[Desktop Feedback: ${topic}]${supportInitialSubject ? ` (${supportInitialSubject})` : ''}\n${trimmedDetails}${diagnosticNote}`;

    try {
      const res = await window.mahiAPI?.submitSupportFeedback?.({
        message: composedMessage,
        userEmail: email.trim() || accountSession?.email || undefined,
        userName: accountSession?.name || undefined,
        source: 'desktop_review_support_flow',
        accountOrPlan: planLimits?.plan || accountSession?.plan || 'free',
      });

      if (!res?.success) {
        setIsSubmitting(false);
        setErrorMsg(res?.error || 'Could not submit your feedback. You can reach us via WhatsApp or Email below.');
        return;
      }

      setIsSubmitting(false);
      setSubmittedTicket({
        ticketRef: res.ticketNumber || res.ticketId,
        reply: res.reply,
      });
      showToast({
        type: 'success',
        title: 'Support Request Received',
        message: res.ticketNumber ? `Ticket ${res.ticketNumber} created.` : 'Our team will review your report shortly.',
      });
    } catch (err: unknown) {
      setIsSubmitting(false);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to submit support feedback.');
    }
  };

  const whatsAppUrl = buildWhatsAppLink(
    `Hi MAHI Browser Support, I need help with: ${topic}${accountSession?.email ? ` (Account: ${accountSession.email})` : ''}`,
  );
  const mailtoUrl = `mailto:${CONTACT_CONFIG.supportEmail}?subject=${encodeURIComponent(`MAHI Browser Support: ${topic}`)}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 dark:bg-slate-950/80 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="support-feedback-modal-title"
    >
      <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden text-slate-700 dark:text-slate-200">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <LifeBuoy size={16} />
            </div>
            <div>
              <h3 id="support-feedback-modal-title" className="text-sm font-bold text-slate-900 dark:text-white">
                Report an Issue or Share Feedback
              </h3>
              <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                Goes directly to MAHI Engineering Support
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeSupportModal}
            aria-label="Close support dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5">
          {submittedTicket ? (
            <div className="space-y-4 py-2">
              <div className="flex items-start gap-3 p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/25">
                <CheckCircle2 size={18} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs">
                  <p className="font-semibold text-emerald-700 dark:text-emerald-300">
                    Feedback submitted{submittedTicket.ticketRef ? ` (${submittedTicket.ticketRef})` : ''}
                  </p>
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    {submittedTicket.reply ||
                      'Thank you for letting us know. Our support team has logged your report and will follow up promptly.'}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={closeSupportModal}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-white transition"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div>
                <label htmlFor="support-topic-select" className="block text-[0.6875rem] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Topic
                </label>
                <select
                  id="support-topic-select"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700/80 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                >
                  {SUPPORT_TOPICS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="support-email-input" className="block text-[0.6875rem] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Contact Email (optional)
                </label>
                <input
                  id="support-email-input"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700/80 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label htmlFor="support-message-input" className="block text-[0.6875rem] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  What happened or what could be better?
                </label>
                <textarea
                  id="support-message-input"
                  rows={4}
                  value={details}
                  onChange={(e) => setDetails(e.target.value)}
                  placeholder="Share steps to reproduce, error messages, or suggestions..."
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700/80 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 resize-none"
                />
              </div>

              <label htmlFor="support-include-diag" className="flex items-center gap-2 text-[0.6875rem] text-slate-500 dark:text-slate-400 cursor-pointer select-none">
                <input
                  id="support-include-diag"
                  type="checkbox"
                  checked={includeDiagnostics}
                  onChange={(e) => setIncludeDiagnostics(e.target.checked)}
                  className="rounded border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 text-emerald-600 focus:ring-emerald-500 accent-emerald-600"
                />
                <span>Attach safe system version diagnostics (OS &amp; Electron version only)</span>
              </label>

              {errorMsg && (
                <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-[0.6875rem] text-rose-700 dark:text-rose-300">
                  {errorMsg}
                </div>
              )}

              <div className="pt-1 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openExternal(whatsAppUrl)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/10 dark:hover:bg-emerald-500/20 border border-emerald-200 dark:border-emerald-500/25 text-[0.6875rem] font-medium text-emerald-700 dark:text-emerald-300 transition"
                  >
                    <MessageCircle size={12} />
                    <span>WhatsApp</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openExternal(mailtoUrl)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-[0.6875rem] font-medium text-slate-700 dark:text-slate-300 transition"
                  >
                    <Mail size={12} />
                    <span>Email</span>
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-xs font-semibold text-white transition"
                >
                  <Send size={12} />
                  <span>{isSubmitting ? 'Sending...' : 'Send Report'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
