import type { Metadata } from 'next';
import CompareHubView from '../../components/CompareHubView';
import JsonLd from '../../components/JsonLd';
import { BRAND } from '../../lib/brand';
import { HUB_FAQS } from '../../lib/compare-data';
import { buildBreadcrumbSchema, buildFaqSchema } from '../../lib/schema';

export const metadata: Metadata = {
  title: 'Compare Anti-Detect Browsers (2026 Benchmarks)',
  description:
    'Head-to-head comparison hub across MAHI Browser, GoLogin, AdsPower, Dolphin{anty}, Multilogin, and Incogniton: engines, CDP stealth, and annual cost.',
  alternates: {
    canonical: '/compare',
  },
  openGraph: {
    title: 'Compare Anti-Detect Browsers (2026 Benchmarks) | MAHI Browser',
    description:
      'Compare MAHI Browser vs GoLogin, AdsPower, Dolphin{anty}, Multilogin, and Incogniton across dual-engine stealth and TCO.',
    url: `${BRAND.website}/compare`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser 2026 Anti-Detect Comparison Hub',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Compare Anti-Detect Browsers (2026 Benchmarks)',
    description:
      '6-browser benchmark across Chromium 138, Camoufox C++, CDP stealth, offline SQLite, and annual cost.',
    images: [BRAND.assets.ogImage],
  },
};

export default function ComparePage() {
  return (
    <>
      <JsonLd
        data={[
          buildFaqSchema(HUB_FAQS),
          buildBreadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Compare', path: '/compare' },
          ]),
        ]}
      />
      <CompareHubView />
    </>
  );
}
