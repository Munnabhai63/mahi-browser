import type React from 'react';
import Image from 'next/image';
import Link from 'next/link';

interface AuthCardShellProps {
  eyebrow: string;
  title: string;
  subtitle: string;
  children: React.ReactNode;
}

/** Shared luxury obsidian authentication card shell for landing auth views. */
export function AuthCardShell({ eyebrow, title, subtitle, children }: AuthCardShellProps) {
  return (
    <main className="relative min-h-screen flex items-center justify-center bg-[#030303] text-white selection:bg-white selection:text-black px-4 py-24 sm:py-32 overflow-hidden">
      <div className="absolute inset-0 z-0 pointer-events-none">
        <Image
          src="/assets/company/hero_walking.jpg"
          alt=""
          fill
          className="object-cover object-center opacity-15 filter contrast-125"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-[#030303]/80 via-[#030303]/95 to-[#030303]" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_800px_500px_at_50%_20%,rgba(255,255,255,0.04),transparent)]" />
      </div>

      <div className="relative z-10 w-full max-w-[440px] rounded-[8px] bg-[#131517] border border-white/10 p-8 sm:p-10 shadow-2xl backdrop-blur-xl">
        <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-white/20 to-transparent" />

        <div className="text-center mb-8">
          <Link href="/" className="inline-block group mb-4" aria-label="MAHI Browser Home">
            <div className="w-11 h-11 rounded-lg bg-zinc-900 border border-zinc-700/60 p-2 shadow-sm flex items-center justify-center group-hover:border-zinc-500 transition-colors">
              <svg className="w-full h-full text-white" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="3" y="3" width="12" height="12" rx="3" stroke="currentColor" strokeWidth="2" fill="none" />
                <rect x="9" y="9" width="12" height="12" rx="3" stroke="currentColor" strokeWidth="2" fill="#18181b" />
              </svg>
            </div>
          </Link>

          <div className="inline-flex items-center gap-2 mb-2">
            <span className="w-1.5 h-1.5 rounded-[1px] bg-[#969290] inline-block" />
            <span className="text-[11px] font-mono font-normal uppercase tracking-[0.05em] text-[#969290]">
              {eyebrow}
            </span>
          </div>

          <h1 className="font-['Spectral',serif] text-2xl sm:text-[32px] font-light tracking-[-0.03em] leading-tight text-white mb-2">
            {title}
          </h1>

          <p className="text-white/60 text-[13px] leading-relaxed max-w-xs mx-auto">
            {subtitle}
          </p>
        </div>

        {children}
      </div>
    </main>
  );
}
