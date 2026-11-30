import type { Metadata } from 'next';
import { getAllDocs } from '../../lib/mdx';
import DocsSidebar from '../../components/DocsSidebar';
import JsonLd from '../../components/JsonLd';
import MarkdownView from '../../components/MarkdownView';
import { BRAND } from '../../lib/brand';
import { buildBreadcrumbSchema, buildTechArticleSchema } from '../../lib/schema';

export const metadata: Metadata = {
  title: 'Documentation & Developer API Guides',
  description:
    'Comprehensive guides and developer API references for MAHI Browser: proxy setup, anti-detect fingerprinting, Playwright automation, and team sync.',
  alternates: {
    canonical: '/docs',
  },
  openGraph: {
    title: 'Documentation & Developer API Guides | MAHI Browser',
    description:
      'Step-by-step guides for proxy setup, Bayesian fingerprint spoofing, Playwright CDP automation, and encrypted team workspaces.',
    url: `${BRAND.website}/docs`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser Technical Documentation',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Documentation & Developer API Guides | MAHI Browser',
    description:
      'Guides for MAHI Browser dual-engine stealth, proxy routing, and headless automation.',
    images: [BRAND.assets.ogImage],
  },
};

export default function DocsPage() {
  const docs = getAllDocs();
  const firstDoc = docs[0];

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
      <JsonLd
        data={[
          buildTechArticleSchema({
            path: '/docs',
            title: firstDoc?.title || 'MAHI Browser Documentation',
            description:
              firstDoc?.description ||
              'Comprehensive guides and developer API references for MAHI Browser.',
            section: firstDoc?.section || 'Documentation',
          }),
          buildBreadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Docs', path: '/docs' },
          ]),
        ]}
      />
      <div className="flex flex-col md:flex-row gap-8 lg:gap-12">
        <DocsSidebar docs={docs} currentSlug={firstDoc?.slug} />

        <article className="flex-1 min-w-0 max-w-4xl">
          {firstDoc ? (
            <div className="space-y-6">
              <div className="border-b border-slate-800 pb-4">
                <span className="text-xs font-semibold uppercase tracking-wider text-red-400">
                  {firstDoc.section}
                </span>
                <h1 className="mt-1 text-3xl sm:text-4xl font-extrabold text-white">
                  {firstDoc.title}
                </h1>
                <p className="mt-2 text-sm text-slate-400">
                  {firstDoc.description}
                </p>
              </div>
              <MarkdownView content={firstDoc.content} suppressLeadingH1 />
            </div>
          ) : (
            <div className="text-slate-400">No documentation guides found.</div>
          )}
        </article>
      </div>
    </div>
  );
}
