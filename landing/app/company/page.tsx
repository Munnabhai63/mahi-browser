import type { Metadata } from 'next';
import CompanyView from '../../components/CompanyView';
import { BRAND } from '../../lib/brand';

export const metadata: Metadata = {
  title: 'About Company & Leadership Team',
  description:
    'Meet Founder Mahipal Choudhary and the engineering team building MAHI Browser, the dual-engine anti-detect browser for enterprise fleets.',
  alternates: {
    canonical: '/company',
  },
  openGraph: {
    title: 'About Company & Leadership Team | MAHI Browser',
    description:
      'Meet Founder Mahipal Choudhary and the engineering team building MAHI Browser.',
    url: `${BRAND.website}/company`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser Leadership and Engineering',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'About Company & Leadership Team | MAHI Browser',
    description:
      'Meet Founder Mahipal Choudhary and the engineering team building MAHI Browser.',
    images: [BRAND.assets.ogImage],
  },
};

export default function CompanyPage() {
  return <CompanyView />;
}
