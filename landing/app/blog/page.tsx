import type { Metadata } from 'next';
import BlogView from '../../components/BlogView';
import { BRAND } from '../../lib/brand';
import { getAllBlogPosts } from '../../lib/mdx';

export const metadata: Metadata = {
  title: 'Engineering Blog & Stealth Teardowns',
  description:
    'Articles, kernel architecture teardowns, and stealth updates from the MAHI Browser engineering team led by Mahipal Choudhary.',
  alternates: {
    canonical: '/blog',
  },
  openGraph: {
    title: 'Engineering Blog & Stealth Teardowns | MAHI Browser',
    description:
      'Deep technical teardowns on Chromium 138 stealth, Camoufox C++ Gecko, and CDP leak elimination.',
    type: 'website',
    url: `${BRAND.website}/blog`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser Engineering Blog',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Engineering Blog & Stealth Teardowns | MAHI Browser',
    description:
      'Deep dives into Chromium 138 stealth, Camoufox Gecko, Rebrowser-Patches, and multi-account ops.',
    images: [BRAND.assets.ogImage],
  },
};

export default function BlogPage() {
  const posts = getAllBlogPosts();
  return <BlogView posts={posts} />;
}
