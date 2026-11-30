import type { Metadata } from 'next';
import JsonLd from '../../../components/JsonLd';
import UseCasePageView from '../../../components/UseCasePageView';
import { BRAND } from '../../../lib/brand';
import { buildBreadcrumbSchema, buildFaqSchema } from '../../../lib/schema';
import { USE_CASE_PILLARS } from '../../../lib/use-cases-data';

const pillar = USE_CASE_PILLARS['affiliate-marketing-media-buying'];

export const metadata: Metadata = {
  title: pillar.seoTitle,
  description: pillar.seoDescription,
  alternates: { canonical: `/use-cases/${pillar.slug}` },
  openGraph: {
    title: `${pillar.seoTitle} | MAHI Browser`,
    description: pillar.seoDescription,
    url: `${BRAND.website}/use-cases/${pillar.slug}`,
    images: [{ url: BRAND.assets.ogImage, width: 1200, height: 630, alt: pillar.name }],
  },
  twitter: {
    card: 'summary_large_image',
    title: pillar.seoTitle,
    description: pillar.seoDescription,
    images: [BRAND.assets.ogImage],
  },
};

export default function AffiliateMediaBuyingUseCasePage() {
  return (
    <>
      <JsonLd
        data={[
          buildFaqSchema(pillar.faqs),
          buildBreadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Use Cases', path: '/use-cases' },
            { name: pillar.shortTitle, path: `/use-cases/${pillar.slug}` },
          ]),
        ]}
      />
      <UseCasePageView pillar={pillar} />
    </>
  );
}
