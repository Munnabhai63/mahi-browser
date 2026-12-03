import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { BookOpen, ExternalLink, LifeBuoy, MessageCircle, MessageSquare, Send, X } from 'lucide-react';
import { CONTACT_CONFIG, buildWhatsAppLink } from '../../10_CONFIG/contact-config.js';
import { websiteUrl } from '../../10_CONFIG/shared/site-config.js';
import { useReviewRewardStore } from '../stores/useReviewRewardStore.js';
import { useToastStore } from '../stores/useToastStore.js';
import { openExternalSafe } from '../utils/open-external.js';

export const SupportChatWidget: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const openSupportModal = useReviewRewardStore((s) => s.openSupportModal);
  const { showToast } = useToastStore();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleOpenExternalLink = async (url: string, fallbackMessage: string) => {
    setIsOpen(false);
    const ok = await openExternalSafe(url);
    if (!ok) {
      showToast({
        type: 'info',
        title: 'Support Contact',
        message: fallbackMessage,
      });
    }
  };

  const docsHref = websiteUrl('/docs', { productionFallback: true });
  const whatsappHref = buildWhatsAppLink();

  return (
    <div ref={containerRef} className="fixed bottom-5 right-5 z-20">
      {isOpen && (
        <div className="absolute bottom-14 right-0 w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl overflow-hidden text-xs animate-in fade-in slide-in-from-bottom-2 duration-150">
          <div className="px-4 py-3 bg-emerald-600 text-white flex items-center justify-between">
            <div className="flex items-center gap-2">
              <LifeBuoy className="w-4 h-4 shrink-0" />
              <div>
                <div className="font-semibold text-[13px] leading-tight">MAHI Support</div>
                <div className="text-[11px] text-emerald-100 flex items-center gap-1.5 mt-0.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-white inline-block" />
                  <span>24/7 Priority Assistance</span>
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close support menu"
              className="p-1 rounded-lg hover:bg-emerald-500 text-emerald-100 hover:text-white transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-1.5 space-y-0.5">
            <button
              type="button"
              onClick={() =>
                void handleOpenExternalLink(
                  whatsappHref,
                  `WhatsApp Support: ${CONTACT_CONFIG.whatsappDisplay}`
                )
              }
              className="w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 transition-colors text-left"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <MessageCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="min-w-0">
                  <span className="font-medium block">WhatsApp 24/7 Support</span>
                  <span className="text-[10px] text-slate-400 block truncate">
                    Direct live chat with support
                  </span>
                </span>
              </span>
              <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => void handleOpenExternalLink(docsHref, docsHref)}
              className="w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-left"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <BookOpen className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                <span className="min-w-0">
                  <span className="font-medium block">Official Support / Docs</span>
                  <span className="text-[10px] text-slate-400 block truncate">
                    Guides, troubleshooting &amp; setup
                  </span>
                </span>
              </span>
              <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                openSupportModal('Desktop Quick Support');
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-left"
            >
              <Send className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
              <span className="min-w-0">
                <span className="font-medium block">Send Feedback</span>
                <span className="text-[10px] text-slate-400 block truncate">
                  Report a bug or request a feature
                </span>
              </span>
            </button>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-label="Open support chat"
        title="24/7 Support & Feedback"
        className="w-11 h-11 rounded-full bg-emerald-500 hover:bg-emerald-600 text-white shadow-lg shadow-emerald-500/30 flex items-center justify-center transition-all active:scale-95"
      >
        {isOpen ? <X className="w-5 h-5" /> : <MessageSquare className="w-5 h-5" />}
      </button>
    </div>
  );
};
