import type { Metadata } from 'next';
import CompareView from '../../../components/CompareView';
import JsonLd from '../../../components/JsonLd';
import { BRAND } from '../../../lib/brand';
import { COMPETITOR_ALTERNATIVES } from '../../../lib/compare-data';
import { buildBreadcrumbSchema, buildFaqSchema } from '../../../lib/schema';

const data = COMPETITOR_ALTERNATIVES['gologin-alternative'];

export const metadata: Metadata = {
  title: data.seoTitle,
  description: data.seoDescription,
  alternates: {
    canonical: '/compare/gologin-alternative',
  },
  openGraph: {
    title: `${data.seoTitle} | MAHI Browser`,
    description: data.seoDescription,
    url: `${BRAND.website}/compare/gologin-alternative`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'Best GoLogin Alternative 2026 — MAHI Browser vs Orbita',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: data.seoTitle,
    description: data.seoDescription,
    images: [BRAND.assets.ogImage],
  },
};

export default function GoLoginAlternativePage() {
  return (
    <>
      <JsonLd
        data={[
          buildFaqSchema(data.faqs),
          buildBreadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Compare', path: '/compare' },
            { name: 'GoLogin Alternative', path: '/compare/gologin-alternative' },
          ]),
        ]}
      />
      <CompareView />
    </>
  );
}
