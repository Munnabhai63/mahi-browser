import type { MetadataRoute } from 'next';
import { BRAND } from '../lib/brand';
import { COMPETITOR_LIST } from '../lib/compare-data';
import { getAllBlogPosts, getAllDocs } from '../lib/mdx';
import { USE_CASE_LIST } from '../lib/use-cases-data';

export const dynamic = 'force-static';

const CORE_RELEASE_LASTMOD = new Date('2026-11-30T00:00:00.000Z');
const EDITORIAL_LASTMOD = new Date('2026-11-28T00:00:00.000Z');
const LEGAL_LASTMOD = new Date(`${BRAND.legal.lastUpdated}T00:00:00.000Z`);

function toValidDate(raw: string | undefined, fallback: Date): Date {
  if (!raw) return fallback;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = BRAND.website;

  const staticRoutes: MetadataRoute.Sitemap = [
    { url: `${baseUrl}/`, lastModified: CORE_RELEASE_LASTMOD },
    { url: `${baseUrl}/features`, lastModified: CORE_RELEASE_LASTMOD },
    { url: `${baseUrl}/methodology`, lastModified: EDITORIAL_LASTMOD },
    { url: `${baseUrl}/fingerprints`, lastModified: CORE_RELEASE_LASTMOD },
    { url: `${baseUrl}/customers`, lastModified: EDITORIAL_LASTMOD },
    { url: `${baseUrl}/compare`, lastModified: CORE_RELEASE_LASTMOD },
    { url: `${baseUrl}/use-cases`, lastModified: CORE_RELEASE_LASTMOD },
    { url: `${baseUrl}/pricing`, lastModified: CORE_RELEASE_LASTMOD },
    { url: `${baseUrl}/download`, lastModified: CORE_RELEASE_LASTMOD },
    { url: `${baseUrl}/book-demo`, lastModified: EDITORIAL_LASTMOD },
    { url: `${baseUrl}/company`, lastModified: EDITORIAL_LASTMOD },
    { url: `${baseUrl}/docs`, lastModified: CORE_RELEASE_LASTMOD },
    { url: `${baseUrl}/blog`, lastModified: CORE_RELEASE_LASTMOD },
    { url: `${baseUrl}/privacy`, lastModified: LEGAL_LASTMOD },
    { url: `${baseUrl}/terms`, lastModified: LEGAL_LASTMOD },
    { url: `${baseUrl}/refund`, lastModified: LEGAL_LASTMOD },
    { url: `${baseUrl}/contact`, lastModified: LEGAL_LASTMOD },
    { url: `${baseUrl}/aup`, lastModified: LEGAL_LASTMOD },
  ];

  const compareRoutes: MetadataRoute.Sitemap = COMPETITOR_LIST.map((item) => ({
    url: `${baseUrl}/compare/${item.slug}`,
    lastModified: CORE_RELEASE_LASTMOD,
  }));

  const useCaseRoutes: MetadataRoute.Sitemap = USE_CASE_LIST.map((pillar) => ({
    url: `${baseUrl}/use-cases/${pillar.slug}`,
    lastModified: CORE_RELEASE_LASTMOD,
  }));

  const docRoutes: MetadataRoute.Sitemap = getAllDocs().map((doc) => ({
    url: `${baseUrl}/docs/${doc.slug}`,
    lastModified: CORE_RELEASE_LASTMOD,
  }));

  const blogRoutes: MetadataRoute.Sitemap = getAllBlogPosts().map((post) => ({
    url: `${baseUrl}/blog/${post.slug}`,
    lastModified: toValidDate(post.date, EDITORIAL_LASTMOD),
  }));

  return [...staticRoutes, ...compareRoutes, ...useCaseRoutes, ...docRoutes, ...blogRoutes];
}
