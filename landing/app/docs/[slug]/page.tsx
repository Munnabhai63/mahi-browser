import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getAllDocs, getDocBySlug } from '../../../lib/mdx';
import DocsSidebar from '../../../components/DocsSidebar';
import JsonLd from '../../../components/JsonLd';
import MarkdownView from '../../../components/MarkdownView';
import { BRAND } from '../../../lib/brand';
import { buildBreadcrumbSchema, buildTechArticleSchema } from '../../../lib/schema';

interface DocPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export function generateStaticParams() {
  const docs = getAllDocs();
  return docs.map((doc) => ({
    slug: doc.slug,
  }));
}

export async function generateMetadata({ params }: DocPageProps): Promise<Metadata> {
  const { slug } = await params;
  const doc = getDocBySlug(slug);
  if (!doc) {
    return { title: 'Documentation Guide' };
  }
  return {
    title: doc.title.includes('MAHI Browser')
      ? { absolute: `${doc.title} — Docs` }
      : doc.title,
    description: doc.description,
    alternates: {
      canonical: `/docs/${doc.slug}`,
    },
    openGraph: {
      title: `${doc.title} | MAHI Browser Docs`,
      description: doc.description,
      url: `${BRAND.website}/docs/${doc.slug}`,
      images: [
        {
          url: BRAND.assets.ogImage,
          width: 1200,
          height: 630,
          alt: doc.title,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: `${doc.title} | MAHI Browser Docs`,
      description: doc.description,
      images: [BRAND.assets.ogImage],
    },
  };
}

export default async function SingleDocPage({ params }: DocPageProps) {
  const { slug } = await params;
  const docs = getAllDocs();
  const doc = getDocBySlug(slug);

  if (!doc) {
    notFound();
  }

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
      <JsonLd
        data={[
          buildTechArticleSchema({
            path: `/docs/${doc.slug}`,
            title: doc.title,
            description: doc.description,
            section: doc.section,
          }),
          buildBreadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Docs', path: '/docs' },
            { name: doc.title, path: `/docs/${doc.slug}` },
          ]),
        ]}
      />
      <div className="flex flex-col md:flex-row gap-8 lg:gap-12">
        <DocsSidebar docs={docs} currentSlug={doc.slug} />

        <article className="flex-1 min-w-0 max-w-4xl space-y-6">
          <div className="border-b border-slate-800 pb-4">
            <span className="text-xs font-semibold uppercase tracking-wider text-red-400">
              {doc.section}
            </span>
            <h1 className="mt-1 text-3xl sm:text-4xl font-extrabold text-white">
              {doc.title}
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              {doc.description}
            </p>
          </div>

          <MarkdownView content={doc.content} suppressLeadingH1 />
        </article>
      </div>
    </div>
  );
}
