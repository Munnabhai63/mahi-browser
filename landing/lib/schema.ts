import {
  DEFAULT_PUBLIC_PLAN_SPECS,
  FREE_PROFILE_LIMIT,
  CANONICAL_PUBLIC_PAID_PLAN_IDS,
} from '../../10_CONFIG/shared/plans';
import { BRAND } from './brand';

export interface BreadcrumbItem {
  name: string;
  path: string;
}

export function buildRootGraphSchema() {
  const baseUrl = BRAND.website;
  const paidSpecs = CANONICAL_PUBLIC_PAID_PLAN_IDS.map((id) => DEFAULT_PUBLIC_PLAN_SPECS[id]);
  const allOffers = [
    {
      '@type': 'Offer',
      name: `Free Plan (${FREE_PROFILE_LIMIT} Local Profiles)`,
      price: '0',
      priceCurrency: 'USD',
      availability: 'https://schema.org/InStock',
      url: `${baseUrl}/download`,
    },
    ...paidSpecs.flatMap((spec) => [
      {
        '@type': 'Offer',
        name: `${spec.name} (${spec.billingLabelUsd})`,
        price: String(spec.priceUsd),
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        url: `${baseUrl}/pricing`,
      },
      {
        '@type': 'Offer',
        name: `${spec.name} (${spec.billingLabelInr})`,
        price: String(spec.priceInr),
        priceCurrency: 'INR',
        availability: 'https://schema.org/InStock',
        url: `${baseUrl}/pricing`,
      },
    ]),
  ];

  const maxUsd = Math.max(...paidSpecs.map((s) => s.priceUsd), 0);

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${baseUrl}/#website`,
        url: `${baseUrl}/`,
        name: BRAND.name,
        description:
          'Enterprise Dual-Engine Anti-Detect Browser with Chromium 138 MV3 Stealth Injection, On-Demand Camoufox C++ Hardened Gecko, Rebrowser-Patches CDP Isolation, and Instant 0% Fee UPI.',
        publisher: { '@id': `${baseUrl}/#organization` },
      },
      {
        '@type': 'Organization',
        '@id': `${baseUrl}/#organization`,
        name: BRAND.name,
        legalName: BRAND.legalName,
        url: `${baseUrl}/`,
        logo: {
          '@type': 'ImageObject',
          url: `${baseUrl}${BRAND.assets.logo}`,
          width: 512,
          height: 512,
        },
        email: BRAND.officialEmail,
        founder: {
          '@type': 'Person',
          name: BRAND.creator,
        },
        contactPoint: {
          '@type': 'ContactPoint',
          email: BRAND.officialEmail,
          contactType: 'customer support',
          availableLanguage: ['English', 'Hindi'],
        },
        sameAs: [
          'https://github.com/Munnabhai63/mahi-browser',
          'https://x.com/MunaBhai63',
          'https://www.linkedin.com/in/mahipal-choudhary-153ba83b1',
        ],
      },
      {
        '@type': 'SoftwareApplication',
        '@id': `${baseUrl}/#software`,
        name: BRAND.name,
        operatingSystem: 'Windows 10, Windows 11, macOS 12+, Linux',
        applicationCategory: 'SecurityApplication, BrowserApplication, BusinessApplication',
        softwareVersion: BRAND.version,
        downloadUrl: `${baseUrl}/download`,
        screenshot: `${baseUrl}${BRAND.assets.logo}`,
        publisher: { '@id': `${baseUrl}/#organization` },
        offers: {
          '@type': 'AggregateOffer',
          priceCurrency: 'USD',
          lowPrice: '0',
          highPrice: String(maxUsd),
          offerCount: String(1 + paidSpecs.length),
          offers: allOffers,
        },
      },
    ],
  };
}

export function buildBreadcrumbSchema(items: BreadcrumbItem[]) {
  const baseUrl = BRAND.website;
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.name,
      item: item.path === '/' ? `${baseUrl}/` : `${baseUrl}${item.path}`,
    })),
  };
}

export function buildBlogPostingSchema(input: {
  slug: string;
  title: string;
  description: string;
  datePublished: string;
  image?: string;
  authorName?: string;
  section?: string;
}) {
  const baseUrl = BRAND.website;
  const imgUrl = input.image
    ? input.image.startsWith('http')
      ? input.image
      : `${baseUrl}${input.image}`
    : `${baseUrl}${BRAND.assets.logo}`;
  const parsedDate = new Date(input.datePublished);
  const isoDate = Number.isNaN(parsedDate.getTime())
    ? '2026-11-30T00:00:00.000Z'
    : parsedDate.toISOString();

  return {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: input.title,
    description: input.description,
    datePublished: isoDate,
    dateModified: isoDate,
    image: imgUrl,
    articleSection: input.section || 'Engineering',
    author: {
      '@type': 'Person',
      name: input.authorName || BRAND.creator,
    },
    publisher: {
      '@id': `${baseUrl}/#organization`,
    },
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': `${baseUrl}/blog/${input.slug}`,
    },
  };
}

export function buildTechArticleSchema(input: {
  path: string;
  title: string;
  description: string;
  section?: string;
  dateModified?: string;
}) {
  const baseUrl = BRAND.website;
  const isoDate = input.dateModified || '2026-11-30T00:00:00.000Z';
  return {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: input.title,
    description: input.description,
    articleSection: input.section || 'Technical Documentation',
    datePublished: isoDate,
    dateModified: isoDate,
    author: {
      '@type': 'Person',
      name: BRAND.creator,
    },
    publisher: {
      '@id': `${baseUrl}/#organization`,
    },
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': `${baseUrl}${input.path}`,
    },
  };
}

export function buildPricingProductSchema() {
  const baseUrl = BRAND.website;
  const paidSpecs = CANONICAL_PUBLIC_PAID_PLAN_IDS.map((id) => DEFAULT_PUBLIC_PLAN_SPECS[id]);
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: `${BRAND.name} v${BRAND.version}`,
    description:
      'Dual-engine anti-detect browser combining Chromium 138 MV3 stealth and native C++ Camoufox Firefox with local SQLite storage and Redis team concurrency locks.',
    brand: {
      '@type': 'Brand',
      name: BRAND.name,
    },
    image: `${baseUrl}${BRAND.assets.logo}`,
    url: `${baseUrl}/pricing`,
    offers: [
      {
        '@type': 'Offer',
        name: `Free Plan (${FREE_PROFILE_LIMIT} Local Profiles)`,
        price: '0',
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        url: `${baseUrl}/download`,
      },
      ...paidSpecs.flatMap((spec) => [
        {
          '@type': 'Offer',
          name: `${spec.name} — ${spec.billingLabelInr}`,
          price: String(spec.priceInr),
          priceCurrency: 'INR',
          availability: 'https://schema.org/InStock',
          url: `${baseUrl}/pricing?plan=${spec.landingSlug}`,
        },
        {
          '@type': 'Offer',
          name: `${spec.name} — ${spec.billingLabelUsd}`,
          price: String(spec.priceUsd),
          priceCurrency: 'USD',
          availability: 'https://schema.org/InStock',
          url: `${baseUrl}/pricing?plan=${spec.landingSlug}&currency=USD`,
        },
      ]),
    ],
  };
}

export function buildContactPageSchema() {
  const baseUrl = BRAND.website;
  return {
    '@context': 'https://schema.org',
    '@type': 'ContactPage',
    name: `Contact ${BRAND.name}`,
    url: `${baseUrl}/contact`,
    mainEntity: {
      '@type': 'Organization',
      '@id': `${baseUrl}/#organization`,
      name: BRAND.name,
      email: BRAND.officialEmail,
      contactPoint: [
        {
          '@type': 'ContactPoint',
          email: BRAND.officialEmail,
          contactType: 'customer support',
        },
        {
          '@type': 'ContactPoint',
          email: BRAND.hubEmail,
          contactType: 'sales',
        },
      ],
    },
  };
}

export function buildFaqSchema(faqs: ReadonlyArray<{ question: string; answer: string }>) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.answer,
      },
    })),
  };
}
