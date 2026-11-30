import type { Metadata } from 'next';
import AlternativePageView from '../../../components/AlternativePageView';
import JsonLd from '../../../components/JsonLd';
import { BRAND } from '../../../lib/brand';
import { COMPETITOR_ALTERNATIVES } from '../../../lib/compare-data';
import { buildBreadcrumbSchema, buildFaqSchema } from '../../../lib/schema';

const profile = COMPETITOR_ALTERNATIVES['dolphin-anty-alternative'];

export const metadata: Metadata = {
  title: profile.seoTitle,
  description: profile.seoDescription,
  alternates: {
    canonical: `/compare/${profile.slug}`,
  },
  openGraph: {
    title: `${profile.seoTitle} | MAHI Browser`,
    description: profile.seoDescription,
    url: `${BRAND.website}/compare/${profile.slug}`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: `Best ${profile.competitorName} Alternative 2026 — MAHI Browser`,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: profile.seoTitle,
    description: profile.seoDescription,
    images: [BRAND.assets.ogImage],
  },
};

export default function DolphinAntyAlternativePage() {
  return (
    <>
      <JsonLd
        data={[
          buildFaqSchema(profile.faqs),
          buildBreadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Compare', path: '/compare' },
            { name: 'Dolphin{anty} Alternative', path: `/compare/${profile.slug}` },
          ]),
        ]}
      />
      <AlternativePageView profile={profile} />
    </>
  );
}
