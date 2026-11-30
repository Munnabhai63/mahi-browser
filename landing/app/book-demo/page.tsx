import type { Metadata } from 'next';
import { BookDemoClient } from '../../components/BookDemoClient';
import JsonLd from '../../components/JsonLd';
import { BRAND } from '../../lib/brand';
import { buildBreadcrumbSchema } from '../../lib/schema';

export const metadata: Metadata = {
  title: 'Book an Enterprise Architecture Review',
  description:
    'Schedule a 1-on-1 architecture review with MAHI Browser engineers for custom C++ engine builds, self-hosted VPC deployment, and enterprise fleet onboarding.',
  alternates: {
    canonical: '/book-demo',
  },
  openGraph: {
    title: 'Book an Enterprise Architecture Review | MAHI Browser',
    description:
      '1-on-1 engineering review for custom C++ stealth builds, on-premise Fastify/Redis deployment, and high-volume profile fleets.',
    url: `${BRAND.website}/book-demo`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser Enterprise Architecture Consultation',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Book an Enterprise Architecture Review | MAHI Browser',
    description:
      '1-on-1 engineering review for custom C++ stealth builds, VPC deployment, and enterprise multi-account fleets.',
    images: [BRAND.assets.ogImage],
  },
};

export default function BookDemoPage() {
  return (
    <>
      <JsonLd
        data={buildBreadcrumbSchema([
          { name: 'Home', path: '/' },
          { name: 'Book Demo', path: '/book-demo' },
        ])}
      />
      <BookDemoClient />
    </>
  );
}
