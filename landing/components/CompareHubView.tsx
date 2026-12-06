'use client';

import { Fragment, useState } from 'react';
import Link from 'next/link';
import {
  COMPETITOR_LIST,
  HUB_FAQS,
  SIX_BROWSER_HUB_MATRIX,
} from '../lib/compare-data';

export default function CompareHubView() {
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const categories = Array.from(new Set(SIX_BROWSER_HUB_MATRIX.map((r) => r.category)));

  return (
    <div className="min-h-screen bg-[#f9f9f9] text-[#080808] selection:bg-black selection:text-white pt-28 sm:pt-36 pb-20">
      <div className="w-full max-w-[1440px] mx-auto px-6 sm:px-10 lg:px-16 space-y-16">
        {/* Hero Header */}
        <section className="relative border-l border-[#d8d8d6] pl-6 sm:pl-8 max-w-4xl space-y-5">
          <div className="inline-flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-[1px] bg-[#080808] inline-block" />
            <span className="text-[11px] font-mono uppercase tracking-[0.18em] text-zinc-600">
              2026 ANTI-DETECT COMPARISON HUB
            </span>
          </div>

          <h1 className="font-['Spectral',serif] text-4xl sm:text-5xl lg:text-[60px] font-light tracking-[-0.03em] leading-[1.08] text-[#080808]">
            MAHI Browser vs Legacy{' '}
            <span className="italic text-zinc-500 font-light">Anti-Detect Fleets</span>
          </h1>

          <p className="text-base sm:text-lg text-[#555555] leading-relaxed max-w-3xl">
            Side-by-side kernel architecture, CDP leak prevention, local SQLite resilience, and annual total cost of ownership across MAHI Browser, GoLogin, AdsPower, Dolphin&#123;anty&#125;, Multilogin, and Incogniton.
          </p>

          <div className="rounded-xl border border-black/10 bg-white p-6 shadow-sm space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-[0.16em] text-red-700 font-semibold">
              TL;DR Architecture Benchmark
            </div>
            <p className="text-sm sm:text-[15px] text-zinc-800 leading-relaxed">
              In 2026, anti-fraud systems flag Chromium-only browsers pretending to be Firefox and detect standard CDP Runtime.enable hooks. MAHI Browser ships native Chromium 138 (rebrowser-patches) plus Camoufox C++ Firefox 135 ESR with 15 free forever local profiles and ₹1,499 ($24)/year unlimited scaling.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              href="/download?auto=true"
              className="inline-flex items-center justify-center rounded-full bg-[#080808] text-white px-6 py-3 text-xs sm:text-sm font-medium hover:bg-zinc-800 transition-colors"
            >
              Download Free (15 Profiles)
            </Link>
            <Link
              href="/pricing"
              className="inline-flex items-center justify-center rounded-full border border-zinc-300 bg-white text-zinc-900 px-5 py-3 text-xs sm:text-sm font-medium hover:bg-zinc-100 transition-colors"
            >
              Inspect Pricing &amp; 0% UPI &rarr;
            </Link>
          </div>
        </section>

        {/* Dedicated Teardown Cards */}
        <section className="space-y-5">
          <h2 className="font-['Spectral',serif] text-3xl font-light text-[#080808]">
            Deep-Dive Alternative Guides
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {COMPETITOR_LIST.map((item) => (
              <Link
                key={item.slug}
                href={`/compare/${item.slug}`}
                className="group rounded-2xl border border-black/10 bg-white p-6 flex flex-col justify-between gap-4 hover:border-black transition-all shadow-sm"
              >
                <div className="space-y-2">
                  <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-zinc-500">
                    vs {item.competitorEngine}
                  </div>
                  <h3 className="text-xl font-semibold text-[#080808] group-hover:underline">
                    MAHI Browser vs {item.competitorName}
                  </h3>
                  <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">
                    {item.shortTagline}
                  </p>
                </div>
                <div className="pt-3 border-t border-zinc-100 flex items-center justify-between text-xs font-medium text-[#080808]">
                  <span>Their base: {item.publishedStartingPriceUsd}</span>
                  <span>Read guide &rarr;</span>
                </div>
              </Link>
            ))}
          </div>
        </section>

        {/* 6-Browser Matrix */}
        <section className="space-y-5">
          <h2 className="font-['Spectral',serif] text-3xl font-light text-[#080808]">
            6-Browser Technical Capability Matrix
          </h2>
          <div className="overflow-x-auto rounded-2xl border border-black/10 bg-white shadow-sm">
            <table className="w-full text-left border-collapse text-xs sm:text-[13px]">
              <thead>
                <tr className="border-b border-black/10 bg-zinc-50 text-zinc-700">
                  <th className="p-4 font-semibold uppercase tracking-wider min-w-[180px]">
                    Capability
                  </th>
                  <th className="p-4 font-semibold text-zinc-900 bg-red-50/40 border-x border-red-200/50 min-w-[200px]">
                    MAHI Browser v1.7.3
                  </th>
                  <th className="p-4 font-semibold min-w-[140px]">GoLogin</th>
                  <th className="p-4 font-semibold min-w-[140px]">AdsPower</th>
                  <th className="p-4 font-semibold min-w-[140px]">Dolphin&#123;anty&#125;</th>
                  <th className="p-4 font-semibold min-w-[140px]">Multilogin</th>
                  <th className="p-4 font-semibold min-w-[140px]">Incogniton</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5">
                {categories.map((cat) => (
                  <Fragment key={`cat-group-${cat}`}>
                    <tr className="bg-zinc-100/80 border-y border-black/5">
                      <td colSpan={7} className="py-2 px-4 text-[11px] font-mono uppercase tracking-[0.16em] text-zinc-700 font-semibold">
                        {cat}
                      </td>
                    </tr>
                    {SIX_BROWSER_HUB_MATRIX.filter((r) => r.category === cat).map((row) => (
                      <tr key={row.capability} className="hover:bg-zinc-50/70 transition-colors">
                        <td className="p-4 font-semibold text-zinc-900">{row.capability}</td>
                        <td className="p-4 font-semibold text-zinc-900 bg-red-50/25 border-x border-red-200/40">
                          {row.mahi}
                        </td>
                        <td className="p-4 text-zinc-600">{row.gologin}</td>
                        <td className="p-4 text-zinc-600">{row.adspower}</td>
                        <td className="p-4 text-zinc-600">{row.dolphin}</td>
                        <td className="p-4 text-zinc-600">{row.multilogin}</td>
                        <td className="p-4 text-zinc-600">{row.incogniton}</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Use-Case Cross-Links */}
        <section className="rounded-2xl border border-black/10 bg-[#0c0c0c] text-white p-8 sm:p-10 space-y-6">
          <div className="max-w-2xl space-y-2">
            <h2 className="font-['Spectral',serif] text-3xl font-light text-white">
              Choose the Right Stack by Operational Vertical
            </h2>
            <p className="text-sm text-zinc-400">
              Explore tailored MAHI Browser guides showing exact Chromium 138 vs Camoufox configurations for your workload.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <Link href="/use-cases/affiliate-marketing-media-buying" className="rounded-xl border border-white/15 bg-white/5 p-4 text-xs sm:text-sm font-medium hover:bg-white/10 transition-colors">
              Affiliate &amp; Media Buying &rarr;
            </Link>
            <Link href="/use-cases/ecommerce-multi-store" className="rounded-xl border border-white/15 bg-white/5 p-4 text-xs sm:text-sm font-medium hover:bg-white/10 transition-colors">
              E-Commerce Multi-Store &rarr;
            </Link>
            <Link href="/use-cases/crypto-web3-airdrops" className="rounded-xl border border-white/15 bg-white/5 p-4 text-xs sm:text-sm font-medium hover:bg-white/10 transition-colors">
              Crypto &amp; Web3 Airdrops &rarr;
            </Link>
            <Link href="/use-cases/web-scraping-automation" className="rounded-xl border border-white/15 bg-white/5 p-4 text-xs sm:text-sm font-medium hover:bg-white/10 transition-colors">
              Web Scraping &amp; CDP Stealth &rarr;
            </Link>
            <Link href="/use-cases/agencies-team-workspaces" className="rounded-xl border border-white/15 bg-white/5 p-4 text-xs sm:text-sm font-medium hover:bg-white/10 transition-colors">
              Agencies &amp; Team Workspaces &rarr;
            </Link>
          </div>
        </section>

        {/* Static-DOM FAQs */}
        <section className="space-y-6 max-w-4xl">
          <h2 className="font-['Spectral',serif] text-3xl font-light text-[#080808]">
            Comparison Hub FAQs
          </h2>
          <div className="divide-y divide-[#e6e3e3] border-y border-[#e6e3e3]">
            {HUB_FAQS.map((faq, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={faq.question} className="py-4">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="w-full flex items-center justify-between text-left py-2 gap-4 group"
                  >
                    <span className="text-base font-medium text-[#080808] group-hover:text-zinc-600 transition-colors">
                      {faq.question}
                    </span>
                    <span className="text-xl font-light text-zinc-500 shrink-0">
                      {isOpen ? '−' : '+'}
                    </span>
                  </button>
                  <div
                    className={
                      isOpen
                        ? 'pt-2 pb-3 text-sm text-[#555555] leading-relaxed'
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
