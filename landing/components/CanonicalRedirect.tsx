'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

interface CanonicalRedirectProps {
  to: string;
  label: string;
}

export default function CanonicalRedirect({ to, label }: CanonicalRedirectProps) {
  const router = useRouter();

  useEffect(() => {
    if (to.includes('#')) {
      window.location.replace(to);
      return;
    }
    router.replace(to);
  }, [router, to]);

  return (
    <section className="min-h-[60vh] flex items-center justify-center px-6 py-24 text-center">
      <div className="max-w-md space-y-4">
        <meta httpEquiv="refresh" content={`0;url=${to}`} />
        <h1 className="text-xl font-semibold text-white">Redirecting to {label}</h1>
        <p className="text-sm text-zinc-400">
          This page has moved to{' '}
          <Link href={to} className="text-white underline underline-offset-4 hover:text-zinc-200">
            {to}
          </Link>
          .
        </p>
      </div>
    </section>
  );
}
