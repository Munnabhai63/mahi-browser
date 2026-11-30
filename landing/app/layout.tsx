import type { Metadata } from 'next';
import { Inter, Spectral } from 'next/font/google';
import './globals.css';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import JsonLd from '../components/JsonLd';
import { BRAND } from '../lib/brand';
import { buildRootGraphSchema } from '../lib/schema';

const inter = Inter({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
});

const spectral = Spectral({
  subsets: ['latin'],
  weight: ['200', '300', '400', '500', '600'],
  style: ['normal', 'italic'],
  variable: '--font-spectral',
  display: 'swap',
});

export const metadata: Metadata = {
  metadataBase: new URL(BRAND.website),
  alternates: {
    canonical: './',
  },
  title: {
    default: 'MAHI Browser — Enterprise Dual-Engine Anti-Detect Browser',
    template: '%s | MAHI Browser',
  },
  description:
    'Enterprise Anti-Detect Browser with Chromium 138 JavaScript MV3 Stealth Injection, On-Demand Camoufox C++ Hardened Gecko, Rebrowser-Patches Automation, and Multi-Seat Sync.',
  keywords: [
    'anti-detect browser',
    'antidetect browser',
    'gologin alternative',
    'adspower alternative',
    'multilogin alternative',
    'chromium 138',
    'camoufox',
    'rebrowser-patches',
    'canvas fingerprint spoofing',
    'webgl fingerprint',
    'distributed profile lock',
    'residential proxy',
    'web scraping stealth',
    'multi-accounting browser',
  ],
  authors: [{ name: BRAND.creator, url: BRAND.website }],
  creator: BRAND.creator,
  publisher: BRAND.legalName,
  icons: {
    icon: BRAND.assets.favicon,
    shortcut: BRAND.assets.favicon,
    apple: BRAND.assets.logo,
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: BRAND.website,
    siteName: BRAND.name,
    title: 'MAHI Browser — Enterprise Dual-Engine Anti-Detect Browser',
    description:
      'Undetectable Chromium 138 with JS-layer MV3 stealth + on-demand Camoufox C++ Gecko engine, distributed Redis concurrency locks, and local SQLite offline operation.',
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser — Enterprise Dual-Engine Anti-Detect Browser',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'MAHI Browser — Enterprise Dual-Engine Anti-Detect',
    description:
      'Undetectable Chromium 138 with JS-layer MV3 stealth + on-demand Camoufox C++ Gecko engine, distributed Redis locks, and local SQLite storage.',
    images: [BRAND.assets.ogImage],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const structuredData = buildRootGraphSchema();

  return (
    <html lang="en" className={`dark scroll-smooth ${inter.variable} ${spectral.variable}`}>
      <head>
        <link rel="stylesheet" href="/assets/css/framer-theme.css" />
        <JsonLd data={structuredData} />
      </head>
      <body className={`${inter.className} min-h-screen flex flex-col bg-[#030303] text-[#ededed] antialiased selection:bg-white selection:text-black`}>
        <Navbar />
        <main className="flex-1 w-full">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
