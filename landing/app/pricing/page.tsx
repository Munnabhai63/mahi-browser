import type { Metadata } from 'next';
import JsonLd from '../../components/JsonLd';
import PricingView from '../../components/PricingView';
import { getPricingFaqs } from '../../components/pricing/pricing-data';
import { BRAND } from '../../lib/brand';
import {
  buildBreadcrumbSchema,
  buildFaqSchema,
  buildPricingProductSchema,
} from '../../lib/schema';

export const metadata: Metadata = {
  title: 'Pricing & Plans — 0% Fee UPI & Crypto',
  description:
    'Save 72% on 6-month Growth and 79% on annual Ultimate billing. Start with 15 free local profiles and instant 0% fee Indian UPI or crypto checkout.',
  alternates: {
    canonical: '/pricing',
  },
  openGraph: {
    title: 'Pricing & Plans — 0% Fee UPI & Crypto | MAHI Browser',
    description:
      'Save up to 79% on annual Ultimate plans. Start with 15 free air-gapped profiles and instant 0% fee Indian UPI or USDT/USDC settlements.',
    url: `${BRAND.website}/pricing`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser Pricing — Starter, Growth, and Ultimate Plans',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Pricing & Plans — 0% Fee UPI & Crypto | MAHI Browser',
    description:
      'Save up to 79% on annual plans with 15 free local profiles and instant 0% fee Indian UPI.',
    images: [BRAND.assets.ogImage],
  },
};

export default function PricingPage() {
  const schemas = [
    buildPricingProductSchema(),
    buildBreadcrumbSchema([
      { name: 'Home', path: '/' },
      { name: 'Pricing', path: '/pricing' },
    ]),
    buildFaqSchema(getPricingFaqs(BRAND.upiId)),
  ];

  return (
    <>
      <JsonLd data={schemas} />
      <PricingView />
    </>
  );
}
