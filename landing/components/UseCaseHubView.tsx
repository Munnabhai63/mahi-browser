'use client';

import { useState } from 'react';
import Link from 'next/link';
import { USE_CASE_HUB_FAQS, USE_CASE_LIST } from '../lib/use-cases-data';

export default function UseCaseHubView() {
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <div className="min-h-screen bg-[#030303] text-[#ededed] selection:bg-white selection:text-black pt-28 sm:pt-36 pb-20">
      <div className="w-full max-w-[1440px] mx-auto px-6 sm:px-10 lg:px-16 space-y-16">
        <section className="relative border-l border-white/15 pl-6 sm:pl-8 max-w-4xl space-y-5">
          <div className="inline-flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-[1px] bg-zinc-400 inline-block" />
            <span className="text-[11px] font-mono uppercase tracking-[0.18em] text-zinc-400">
              OPERATIONAL USE CASES • v1.7.0
            </span>
          </div>

          <h1 className="font-['Spectral',serif] text-4xl sm:text-5xl lg:text-[58px] font-light tracking-[-0.03em] leading-[1.08] text-white">
            Dual-Engine Stealth Built for High-Stakes Operations
          </h1>

          <p className="text-base sm:text-lg text-zinc-400 leading-relaxed max-w-3xl">
            Every industry fights distinct anti-fraud checks. Explore verified engine, proxy, WebRTC, and concurrency architectures tailored for media buying, multi-store commerce, Web3 wallets, Playwright scraping, and agency teams.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              href="/download?auto=true"
              className="inline-flex items-center justify-center rounded-full bg-white text-black px-6 py-3 text-xs sm:text-sm font-medium hover:bg-zinc-200 transition-colors"
            >
              Download Free (15 Profiles)
            </Link>
            <Link
              href="/compare"
              className="inline-flex items-center justify-center rounded-full border border-white/20 bg-white/5 text-white px-5 py-3 text-xs sm:text-sm font-medium hover:bg-white/10 transition-colors"
            >
              Compare vs Competitors &rarr;
            </Link>
          </div>
        </section>

        <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {USE_CASE_LIST.map((item) => (
            <Link
              key={item.slug}
              href={`/use-cases/${item.slug}`}
              className="group rounded-2xl border border-white/10 bg-[#0c0e11] p-7 flex flex-col justify-between gap-5 hover:border-white/30 transition-all"
            >
              <div className="space-y-3">
                <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-zinc-400">
                  {item.badge}
                </div>
                <h2 className="font-['Spectral',serif] text-2xl font-light text-white group-hover:underline">
                  {item.name}
                </h2>
                <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                  {item.seoDescription}
                </p>
              </div>
              <div className="pt-4 border-t border-white/10 flex items-center justify-between text-xs font-mono text-zinc-300">
                <span>{item.targetPlatforms[0]}</span>
                <span>Open blueprint &rarr;</span>
              </div>
            </Link>
          ))}
        </section>

        <section className="space-y-6 max-w-4xl">
          <h2 className="font-['Spectral',serif] text-3xl font-light text-white">
            Frequently Asked Questions
          </h2>
          <div className="divide-y divide-white/10 border-y border-white/10">
            {USE_CASE_HUB_FAQS.map((faq, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={faq.question} className="py-4">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="w-full flex items-center justify-between text-left py-2 gap-4 group"
                  >
                    <span className="text-base font-medium text-white group-hover:text-zinc-300 transition-colors">
                      {faq.question}
                    </span>
                    <span className="text-xl font-light text-zinc-400 shrink-0">
                      {isOpen ? '−' : '+'}
                    </span>
                  </button>
                  <div
                    className={
                      isOpen
                        ? 'pt-2 pb-3 text-sm text-zinc-400 leading-relaxed'
                        : 'hidden'
                    }
                    aria-hidden={!isOpen}
                  >
                    {faq.answer}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
