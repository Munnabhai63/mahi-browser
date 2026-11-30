import type { Metadata } from 'next';
import CustomersView from '../../components/CustomersView';
import { BRAND } from '../../lib/brand';

export const metadata: Metadata = {
  title: 'Customers & Enterprise Growth Case Studies',
  description:
    'See how performance marketing agencies, e-commerce sellers, and data teams scale ban-free fleets with MAHI Browser dual-engine stealth.',
  alternates: {
    canonical: '/customers',
  },
  openGraph: {
    title: 'Customers & Enterprise Growth Case Studies | MAHI Browser',
    description:
      'How top performance marketing fleets, e-commerce brands, and data scrapers scale with MAHI Browser.',
    url: `${BRAND.website}/customers`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser Customer Case Studies',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Customers & Enterprise Growth Case Studies | MAHI Browser',
    description:
      'Case studies across media buying, e-commerce multi-store ops, and undetectable web scraping.',
    images: [BRAND.assets.ogImage],
  },
};

export default function CustomersPage() {
  return <CustomersView />;
}
