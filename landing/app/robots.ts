import type { MetadataRoute } from 'next';
import { BRAND } from '../lib/brand';

export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
  const baseUrl = BRAND.website;

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/api/', '/download/setup', '/download/portable'],
      },
      {
        userAgent: [
          'GPTBot',
          'OAI-SearchBot',
          'ChatGPT-User',
          'ClaudeBot',
          'Claude-SearchBot',
          'Claude-User',
          'PerplexityBot',
          'Google-Extended',
          'Applebot',
          'Applebot-Extended',
          'Amazonbot',
        ],
        allow: '/',
        disallow: ['/api/', '/download/setup', '/download/portable'],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
