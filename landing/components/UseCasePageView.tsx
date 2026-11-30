'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  type UseCasePillar,
  USE_CASE_LIST,
} from '../lib/use-cases-data';

interface UseCasePageViewProps {
  pillar: UseCasePillar;
}

export default function UseCasePageView({ pillar }: UseCasePageViewProps) {
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const siblings = USE_CASE_LIST.filter((u) => u.slug !== pillar.slug);

  return (
    <div className="min-h-screen bg-[#030303] text-[#ededed] selection:bg-white selection:text-black pt-28 sm:pt-36 pb-20">
      <div className="w-full max-w-[1440px] mx-auto px-6 sm:px-10 lg:px-16 space-y-16">
        {/* Hero */}
        <section className="relative border-l border-white/15 pl-6 sm:pl-8 max-w-4xl space-y-5">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono uppercase tracking-[0.16em] text-zinc-400">
            <Link href="/use-cases" className="hover:text-white transition-colors">
              Use Cases
            </Link>
            <span>/</span>
            <span className="text-white">{pillar.badge}</span>
          </div>

          <h1 className="font-['Spectral',serif] text-4xl sm:text-5xl lg:text-[56px] font-light tracking-[-0.03em] leading-[1.08] text-white">
            {pillar.headline}
          </h1>

          {/* Direct GEO Quick-Answer Box */}
          <div className="rounded-xl border border-white/15 bg-[#0c0e11] p-6 space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-[0.16em] text-zinc-400">
              Recommended Architecture • {pillar.recommendedEngine}
            </div>
            <p className="text-sm sm:text-[15px] text-zinc-200 leading-relaxed font-normal">
              {pillar.directAnswer}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {pillar.targetPlatforms.map((platform) => (
              <span
                key={platform}
                className="rounded-full border border-white/15 bg-white/5 px-3.5 py-1 text-xs font-mono text-zinc-300"
              >
                {platform}
              </span>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Link
              href="/download?auto=true"
              className="inline-flex items-center justify-center rounded-full bg-white text-black px-6 py-3 text-xs sm:text-sm font-medium hover:bg-zinc-200 transition-colors"
            >
              Download Free (15 Profiles)
            </Link>
            <Link
              href="/pricing"
              className="inline-flex items-center justify-center rounded-full border border-white/20 bg-white/5 text-white px-5 py-3 text-xs sm:text-sm font-medium hover:bg-white/10 transition-colors"
            >
              View Plans &amp; 0% UPI &rarr;
            </Link>
            <Link
              href={pillar.relatedDocsPath}
              className="inline-flex items-center justify-center text-xs sm:text-sm font-mono text-zinc-400 hover:text-white underline px-2"
            >
              {pillar.relatedDocsLabel} &rarr;
            </Link>
          </div>
        </section>

        {/* Risks Eliminated & Blueprint Config */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-5 rounded-2xl border border-white/10 bg-[#0c0d10] p-7 sm:p-8 space-y-5">
            <h2 className="font-['Spectral',serif] text-2xl sm:text-3xl font-light text-white">
              Detection Risks Eliminated
            </h2>
            <ul className="space-y-4 text-sm text-zinc-300 leading-relaxed">
              {pillar.risksSolved.map((risk) => (
                <li key={risk} className="flex items-start gap-3">
                  <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-white shrink-0" />
                  <span>{risk}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-7 overflow-x-auto rounded-2xl border border-white/10 bg-[#0c0d10]">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-white/10 bg-white/[0.03] text-zinc-400">
                  <th className="p-4 sm:p-5 font-mono uppercase tracking-wider text-[11px]">
                    Stack Layer
                  </th>
                  <th className="p-4 sm:p-5 font-mono uppercase tracking-wider text-[11px] text-white">
                    MAHI Standard Setting
                  </th>
                  <th className="p-4 sm:p-5 font-mono uppercase tracking-wider text-[11px]">
                    Engineering Rationale
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {pillar.configSpecs.map((spec) => (
                  <tr key={spec.layer} className="hover:bg-white/[0.02] transition-colors">
                    <td className="p-4 sm:p-5 font-semibold text-white">{spec.layer}</td>
                    <td className="p-4 sm:p-5 font-medium text-zinc-200">{spec.recommendation}</td>
                    <td className="p-4 sm:p-5 text-zinc-400 leading-relaxed">{spec.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Concrete Workflow / Config Snippet */}
        <section className="rounded-2xl border border-white/10 bg-[#090a0c] p-6 sm:p-8 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-['Spectral',serif] text-2xl font-light text-white">
              {pillar.codeSnippetTitle}
            </h2>
            <span className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-zinc-400">
              {pillar.codeSnippetLanguage}
            </span>
          </div>
          <pre className="overflow-x-auto rounded-xl border border-white/10 bg-black p-4 text-xs sm:text-[13px] font-mono text-zinc-200 leading-relaxed">
            <code>{pillar.codeSnippet}</code>
          </pre>
        </section>

        {/* Static-DOM FAQs */}
        <section className="space-y-6 max-w-4xl">
          <h2 className="font-['Spectral',serif] text-3xl font-light text-white">
            Frequently Asked Questions
          </h2>
          <div className="divide-y divide-white/10 border-y border-white/10">
            {pillar.faqs.map((faq, idx) => {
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

        {/* Other Use Cases & Compare Links */}
        <section className="rounded-2xl border border-white/10 bg-[#0c0d10] p-7 sm:p-8 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2 className="font-['Spectral',serif] text-2xl font-light text-white">
              More MAHI Browser Use Cases
            </h2>
            <Link href="/compare" className="text-xs sm:text-sm font-medium text-white underline">
              Compare vs Competitors &rarr;
            </Link>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {siblings.map((item) => (
              <Link
                key={item.slug}
                href={`/use-cases/${item.slug}`}
                className="rounded-xl border border-white/10 bg-white/[0.03] p-4 hover:border-white/30 transition-colors"
              >
                <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                  {item.badge}
                </div>
                <div className="text-sm font-semibold text-white mt-1">
                  {item.shortTitle} &rarr;
                </div>
              </Link>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
