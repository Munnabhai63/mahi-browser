import type { Metadata } from 'next';
import JsonLd from '../../components/JsonLd';
import UseCaseHubView from '../../components/UseCaseHubView';
import { BRAND } from '../../lib/brand';
import { buildBreadcrumbSchema, buildFaqSchema } from '../../lib/schema';
import { USE_CASE_HUB_FAQS } from '../../lib/use-cases-data';

export const metadata: Metadata = {
  title: 'Use Cases — Media Buying, E-Commerce & Scraping',
  description:
    'Explore verified MAHI Browser blueprints for affiliate marketing, Amazon/Shopify multi-store, Web3 airdrop isolation, Playwright scraping, and agency workspaces.',
  alternates: {
    canonical: '/use-cases',
  },
  openGraph: {
    title: 'Use Cases — Media Buying, E-Commerce & Scraping | MAHI Browser',
    description:
      'Verified dual-engine Chromium 138 + Camoufox configurations for every multi-account workflow.',
    url: `${BRAND.website}/use-cases`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser Operational Use Cases',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Use Cases — Media Buying, E-Commerce & Scraping',
    description:
      'Verified blueprints for media buying, e-commerce, Web3 wallets, Playwright scraping, and agencies.',
    images: [BRAND.assets.ogImage],
  },
};

export default function UseCasesPage() {
  return (
    <>
      <JsonLd
        data={[
          buildFaqSchema(USE_CASE_HUB_FAQS),
          buildBreadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Use Cases', path: '/use-cases' },
          ]),
        ]}
      />
      <UseCaseHubView />
    </>
  );
}
