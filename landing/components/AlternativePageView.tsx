'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  type CompetitorProfile,
  COMPETITOR_LIST,
} from '../lib/compare-data';

interface AlternativePageViewProps {
  profile: CompetitorProfile;
}

export default function AlternativePageView({ profile }: AlternativePageViewProps) {
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const siblings = COMPETITOR_LIST.filter((c) => c.slug !== profile.slug);

  const trackDownload = () => {
    try {
      if (typeof window !== 'undefined' && navigator.sendBeacon) {
        const blob = new Blob(
          [JSON.stringify({ eventName: 'download_started', source: profile.slug })],
          { type: 'application/json' }
        );
        navigator.sendBeacon('/api/v1/funnel/track', blob);
      }
    } catch (err) {
      console.debug('[AlternativePageView] telemetry skipped', err);
    }
  };

  return (
    <div className="min-h-screen bg-[#f9f9f9] text-[#080808] selection:bg-black selection:text-white pt-28 sm:pt-36 pb-20">
      <div className="w-full max-w-[1440px] mx-auto px-6 sm:px-10 lg:px-16 space-y-16">
        {/* Hero */}
        <section className="relative border-l border-[#d8d8d6] pl-6 sm:pl-8 max-w-4xl space-y-5">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono uppercase tracking-[0.16em] text-zinc-500">
            <Link href="/compare" className="hover:text-black transition-colors">
              Compare Browsers
            </Link>
            <span>/</span>
            <span className="text-[#080808]">MAHI vs {profile.competitorName}</span>
          </div>

          <h1 className="font-['Spectral',serif] text-4xl sm:text-5xl lg:text-[58px] font-light tracking-[-0.03em] leading-[1.08] text-[#080808]">
            Best {profile.competitorName} Alternative{' '}
            <span className="italic text-zinc-500 font-light">2026</span>
          </h1>

          <p className="text-base sm:text-lg text-[#555555] leading-relaxed max-w-3xl">
            {profile.shortTagline}
          </p>

          {/* Direct GEO Quick-Answer Box */}
          <div className="rounded-xl border border-black/10 bg-white p-6 shadow-sm space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-[0.16em] text-red-700 font-semibold">
              Direct Technical Verdict
            </div>
            <p className="text-sm sm:text-[15px] text-zinc-800 leading-relaxed font-normal">
              {profile.quickAnswer}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Link
              href="/download?auto=true"
              onClick={trackDownload}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-[#080808] text-white px-6 py-3 text-xs sm:text-sm font-medium hover:bg-zinc-800 transition-colors shadow-sm"
            >
              Download Free (15 Profiles)
            </Link>
            <Link
              href="/pricing"
              className="inline-flex items-center justify-center rounded-full border border-zinc-300 bg-white text-zinc-900 px-5 py-3 text-xs sm:text-sm font-medium hover:bg-zinc-100 transition-colors"
            >
              View Plans &amp; 0% UPI &rarr;
            </Link>
          </div>
        </section>

        {/* Summary Metrics Strip */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="rounded-xl border border-black/10 bg-white p-6 space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-zinc-500">
              {profile.competitorName} Cost Baseline
            </div>
            <div className="text-xl font-semibold text-zinc-900">
              {profile.publishedStartingPriceUsd}
            </div>
            <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">
              {profile.annualSavingsSummary}
            </p>
          </div>

          <div className="rounded-xl border border-black/10 bg-white p-6 space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-zinc-500">
              Architecture Delta
            </div>
            <div className="text-xl font-semibold text-zinc-900">Dual-Engine v1.7.0</div>
            <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">
              {profile.architectureSummary}
            </p>
          </div>

          <div className="rounded-xl border border-black/10 bg-white p-6 space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-zinc-500">
              Switch Time
            </div>
            <div className="text-xl font-semibold text-zinc-900">
              {profile.migrationTimeLabel}
            </div>
            <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">
              Bulk JSON &amp; Netscape cookie import preserves active logins alongside your existing HTTP/SOCKS5 proxies.
            </p>
          </div>
        </section>

        {/* Comparison Table */}
        <section className="space-y-5">
          <h2 className="font-['Spectral',serif] text-3xl sm:text-4xl font-light text-[#080808] tracking-tight">
            MAHI Browser vs {profile.competitorName} Capability Matrix
          </h2>

          <div className="overflow-x-auto rounded-2xl border border-black/10 bg-white shadow-sm">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-black/10 bg-zinc-50 text-zinc-700">
                  <th className="p-4 sm:p-5 font-semibold uppercase tracking-wider text-xs w-1/4">
                    Capability
                  </th>
                  <th className="p-4 sm:p-5 font-semibold text-zinc-900 bg-red-50/40 border-x border-red-200/50 w-2/5">
                    MAHI Browser v1.7.0
                  </th>
                  <th className="p-4 sm:p-5 font-semibold text-zinc-700 w-1/3">
                    {profile.competitorName} ({profile.competitorEngine})
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5">
                {profile.comparisonRows.map((row) => (
                  <tr key={row.capability} className="hover:bg-zinc-50/60 transition-colors">
                    <td className="p-4 sm:p-5 font-semibold text-zinc-900">{row.capability}</td>
                    <td className="p-4 sm:p-5 font-medium text-zinc-900 bg-red-50/25 border-x border-red-200/40">
                      {row.mahi}
                    </td>
                    <td className="p-4 sm:p-5 text-zinc-600">{row.competitor}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Why Teams Switch + Migration Checklist */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="rounded-2xl border border-black/10 bg-white p-7 sm:p-8 space-y-5">
            <h2 className="font-['Spectral',serif] text-2xl sm:text-3xl font-light text-[#080808]">
              Why Operators Switch from {profile.competitorName}
            </h2>
            <ul className="space-y-3.5 text-sm text-zinc-700 leading-relaxed">
              {profile.primaryPainPoints.map((point) => (
                <li key={point} className="flex items-start gap-3">
                  <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-red-600 shrink-0" />
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-2xl border border-black/10 bg-[#0d0d0d] text-white p-7 sm:p-8 space-y-5">
            <h2 className="font-['Spectral',serif] text-2xl sm:text-3xl font-light text-white">
              4-Step Zero-Downtime Migration
            </h2>
            <ol className="space-y-4">
              {profile.migrationSteps.map((step, index) => (
                <li key={step.title} className="flex items-start gap-3.5">
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10 border border-white/20 text-xs font-mono text-white">
                    {index + 1}
                  </span>
                  <div>
                    <div className="text-sm font-semibold text-white">{step.title}</div>
                    <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed mt-0.5">
                      {step.detail}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Static-DOM FAQ Accordion */}
        <section className="space-y-6 max-w-4xl">
          <h2 className="font-['Spectral',serif] text-3xl font-light text-[#080808]">
            {profile.competitorName} Migration FAQs
          </h2>
          <div className="divide-y divide-[#e6e3e3] border-y border-[#e6e3e3]">
            {profile.faqs.map((faq, idx) => {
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

        {/* Internal Cross-Links */}
        <section className="rounded-2xl border border-black/10 bg-white p-7 sm:p-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <h2 className="font-['Spectral',serif] text-2xl font-light text-[#080808]">
              Explore More Comparisons &amp; Workflows
            </h2>
            <Link href="/compare" className="text-xs sm:text-sm font-medium text-[#080808] underline">
              View All 6 Browsers Matrix &rarr;
            </Link>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {siblings.map((sibling) => (
              <Link
                key={sibling.slug}
                href={`/compare/${sibling.slug}`}
                className="rounded-xl border border-zinc-200 p-4 hover:border-black transition-colors bg-[#f9f9f9]"
              >
                <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
                  Alternative Guide
                </div>
                <div className="text-sm font-semibold text-[#080808] mt-1">
                  MAHI vs {sibling.competitorName} &rarr;
                </div>
              </Link>
            ))}
          </div>
          <div className="flex flex-wrap gap-4 pt-2 text-xs font-mono text-zinc-600">
            <Link href="/use-cases/affiliate-marketing-media-buying" className="hover:text-black underline">
              Affiliate &amp; Ad Ops Guide
            </Link>
            <Link href="/use-cases/web-scraping-automation" className="hover:text-black underline">
              Playwright CDP Stealth Guide
            </Link>
            <Link href="/docs/getting-started" className="hover:text-black underline">
              Quick-Start Docs
            </Link>
            <Link href="/methodology" className="hover:text-black underline">
              Testing Methodology
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
