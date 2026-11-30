import type { Metadata } from 'next';
import { FeaturesClient } from '../../components/FeaturesClient';
import JsonLd from '../../components/JsonLd';
import { BRAND } from '../../lib/brand';
import { buildBreadcrumbSchema, buildFaqSchema } from '../../lib/schema';

const FEATURES_FAQS = [
  {
    question: 'How does Mahi Browser eliminate CDP leaks and bypass Cloudflare Turnstile?',
    answer:
      'Mahi Browser integrates custom rebrowser-patches at the C++ and MV3 execution boundary. Unlike standard tools that leak Runtime.enable and inspector ports, Mahi Browser executes scripts in an isolated main world context that leaves zero automation footprint.',
  },
  {
    question: 'How does the Dual-Engine (Chromium 138 + Camoufox) system work?',
    answer:
      'You get two native engines in one client: Chromium 138 with ultra-fast JavaScript MV3 stealth injection for standard high-volume workloads, and Camoufox (a C++ hardened Gecko kernel) on-demand for extreme anti-bot networks like DataDome and CreepJS.',
  },
  {
    question: 'Can I import existing profiles from GoLogin, AdsPower, or Dolphin{anty}?',
    answer:
      'Yes. Mahi Browser offers 1-click automated bulk import via JSON and CSV, migrating cookies, localStorage, extensions, and proxy credentials with zero downtime.',
  },
  {
    question: 'What proxy protocols and IP health checks are supported?',
    answer:
      'Natively supports HTTP, HTTPS, SOCKS5, 4G/5G mobile, and residential proxies with automated rotation endpoints and real-time latency and IP leak checks built in.',
  },
  {
    question: 'How does the 0% Indian UPI payment gateway work?',
    answer: `Indian teams can pay directly bank-to-bank via UPI (VPA: ${BRAND.upiId}). There are 0% gateway transaction fees, instant license activation, and direct WhatsApp and email support.`,
  },
] as const;

export const metadata: Metadata = {
  title: 'Dual-Engine Stealth & Rebrowser Features',
  description:
    'Explore Chromium 138 MV3 stealth, Camoufox C++ Gecko, Rebrowser-Patches CDP isolation, Redis profile mutex, and automated RPA workflows in MAHI Browser.',
  alternates: {
    canonical: '/features',
  },
  openGraph: {
    title: 'Dual-Engine Stealth & Rebrowser Features | MAHI Browser',
    description:
      'Chromium 138 MV3 stealth, Camoufox C++ Gecko, Rebrowser-Patches CDP isolation, and Redis-locked team synchronization.',
    url: `${BRAND.website}/features`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser Dual-Engine Stealth Features',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Dual-Engine Stealth & Rebrowser Features | MAHI Browser',
    description:
      'Chromium 138 MV3 stealth, Camoufox C++ Gecko, Rebrowser-Patches CDP isolation, and Redis team locks.',
    images: [BRAND.assets.ogImage],
  },
};

export default function FeaturesPage() {
  return (
    <>
      <JsonLd
        data={[
          buildFaqSchema(FEATURES_FAQS),
          buildBreadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Features', path: '/features' },
          ]),
        ]}
      />
      <FeaturesClient />
    </>
  );
}
