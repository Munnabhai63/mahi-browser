import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import JsonLd from '../../../components/JsonLd';
import MarkdownView from '../../../components/MarkdownView';
import { BRAND } from '../../../lib/brand';
import { getAllBlogPosts, getBlogPostBySlug } from '../../../lib/mdx';
import { buildBlogPostingSchema, buildBreadcrumbSchema } from '../../../lib/schema';

interface BlogPostPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export function generateStaticParams() {
  return getAllBlogPosts().map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({ params }: BlogPostPageProps): Promise<Metadata> {
  const { slug } = await params;
  const post = getBlogPostBySlug(slug);
  if (!post) {
    return { title: 'Engineering Article' };
  }

  const resolvedTitle = post.title.includes('MAHI Browser')
    ? { absolute: post.title }
    : post.title;

  return {
    title: resolvedTitle,
    description: post.description,
    alternates: {
      canonical: `/blog/${slug}`,
    },
    openGraph: {
      title: post.title,
      description: post.description,
      type: 'article',
      publishedTime: post.date,
      url: `${BRAND.website}/blog/${slug}`,
      images: [post.image || BRAND.assets.ogImage],
    },
    twitter: {
      card: 'summary_large_image',
      title: post.title,
      description: post.description,
      images: [post.image || BRAND.assets.ogImage],
    },
  };
}

export default async function SingleBlogPostPage({ params }: BlogPostPageProps) {
  const { slug } = await params;
  const post = getBlogPostBySlug(slug);
  if (!post) {
    notFound();
  }

  const related = getAllBlogPosts()
    .filter((p) => p.slug !== post.slug)
    .slice(0, 3);

  return (
    <div className="min-h-screen bg-[#f9f9f9] text-[#030303] selection:bg-black selection:text-white pt-28 sm:pt-32 pb-24">
      <JsonLd
        data={[
          buildBlogPostingSchema({
            slug: post.slug,
            title: post.title,
            description: post.description,
            datePublished: post.date,
            image: post.image,
            authorName: post.author,
            section: post.category,
          }),
          buildBreadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Blog', path: '/blog' },
            { name: post.title, path: `/blog/${post.slug}` },
          ]),
        ]}
      />
      <div className="w-full max-w-[1440px] mx-auto px-6 sm:px-10">
        <div className="w-full pl-6 sm:pl-8 border-l border-[#e6e3e3] space-y-16">
          <div>
            <Link
              href="/blog"
              className="inline-flex items-center gap-2 text-[13px] font-normal text-[#636363] hover:text-black transition-colors"
            >
              <span>↶ All Posts</span>
            </Link>
          </div>

          <header className="space-y-4 max-w-4xl">
            <h1 className="font-['Spectral',serif] text-3xl sm:text-4xl lg:text-[52px] font-light leading-[1.12] tracking-[-0.04em] text-[#080808]">
              {post.title}
            </h1>
            <div className="text-[11px] font-mono uppercase tracking-[0.05em] text-[#969290]">
              {post.category} • {post.date} • {post.readTime}
            </div>
            <p className="text-base sm:text-lg text-[#636363] leading-relaxed pt-2">
              {post.description}
            </p>
          </header>

          <div className="relative w-full aspect-[16/9] sm:aspect-[21/9] rounded-[4px] overflow-hidden bg-zinc-200 shadow-sm max-w-[1380px]">
            <Image
              src={post.image}
              alt={post.title}
              fill
              className="object-cover object-center"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 max-w-[1380px] pt-4">
            <aside className="lg:col-span-4 space-y-8">
              <div className="sticky top-28 space-y-8">
                <div>
                  <div className="text-[11px] font-mono uppercase tracking-[0.05em] text-[#969290] mb-1">
                    PUBLISHED
                  </div>
                  <div className="text-[14px] font-medium text-[#080808]">
                    {post.date}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-mono uppercase tracking-[0.05em] text-[#969290] mb-3">
                    AUTHOR
                  </div>
                  <div className="flex items-center gap-3">
                    <Image
                      src={post.authorImage}
                      alt={post.author}
                      width={40}
                      height={40}
                      className="w-10 h-10 rounded-full object-cover bg-zinc-200"
                    />
                    <div>
                      <div className="text-[14px] font-medium text-[#080808]">
                        {post.author}
                      </div>
                      <div className="text-[11px] font-mono uppercase tracking-[0.05em] text-[#969290]">
                        {post.authorRole}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-3 pt-2">
                  <Link
                    href="/download?auto=true"
                    className="inline-flex items-center justify-center rounded-full bg-[#080808] text-white px-5 py-2.5 text-[14px] font-normal hover:bg-zinc-800 transition-colors shadow-sm"
                  >
                    Download Free (15 Profiles)
                  </Link>
                  <div className="flex flex-wrap gap-3 text-xs font-mono text-zinc-600 pt-2">
                    <Link href="/compare" className="underline hover:text-black">
                      Compare Browsers
                    </Link>
                    <Link href="/use-cases" className="underline hover:text-black">
                      Use Cases
                    </Link>
                    <Link href="/docs" className="underline hover:text-black">
                      Docs
                    </Link>
                  </div>
                </div>
              </div>
            </aside>

            <article className="lg:col-span-8 max-w-[780px]">
              <MarkdownView content={post.content} suppressLeadingH1 theme="light" />
            </article>
          </div>

          <section className="pt-20 border-t border-[#e6e3e3] max-w-[1380px] space-y-12">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <h2 className="font-['Spectral',serif] text-3xl sm:text-4xl font-light text-[#080808] tracking-[-0.03em]">
                Read Next
              </h2>
              <Link
                href="/blog"
                className="inline-flex items-center justify-center rounded-full bg-[#080808] text-white px-5 py-2 text-[13px] font-normal hover:bg-zinc-800 transition-colors w-fit shadow-sm"
              >
                View All Articles
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              {related.map((rel) => (
                <Link
                  key={rel.slug}
                  href={`/blog/${rel.slug}`}
                  className="group flex flex-col justify-between"
                >
                  <div>
                    <div className="relative w-full h-[1px] bg-[#d8d8d6] mb-4 overflow-hidden">
                      <div className="absolute inset-0 bg-[#080808] -translate-x-full group-hover:translate-x-0 transition-transform duration-500 ease-out" />
                    </div>

                    <div className="text-[11px] font-mono font-normal uppercase tracking-[0.05em] text-[#969290] mb-3">
                      {rel.category}
                    </div>

                    <div className="relative aspect-[16/9] w-full rounded-[4px] overflow-hidden bg-zinc-200 mb-4">
                      <Image
                        src={rel.image}
                        alt={rel.title}
                        fill
                        className="object-cover group-hover:scale-[1.03] transition-transform duration-500 ease-out"
                      />
                    </div>

                    <div className="text-[11px] font-mono font-normal uppercase tracking-[0.05em] text-[#969290] mb-2">
                      {rel.date} • {rel.readTime}
                    </div>

                    <h3 className="text-[18px] font-medium leading-[1.3] tracking-[-0.02em] text-[#080808] group-hover:text-black transition-colors mb-2">
                      {rel.title}
                    </h3>

                    <p className="text-[13.5px] font-normal leading-[1.45] text-[#636363] line-clamp-2">
                      {rel.description}
                    </p>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
