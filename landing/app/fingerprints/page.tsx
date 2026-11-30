import type { Metadata } from 'next';
import { FingerprintsClient } from '../../components/FingerprintsClient';
import JsonLd from '../../components/JsonLd';
import { BRAND } from '../../lib/brand';
import { buildBreadcrumbSchema, buildFaqSchema } from '../../lib/schema';

const FINGERPRINT_FAQS = [
  {
    question: 'How does MAHI Browser prevent Canvas fingerprinting without breaking images?',
    answer:
      'MAHI Browser applies a deterministic sub-pixel mathematical perturbation to 2D canvas drawing routines. This alters the cryptographic hash calculated by anti-bot scripts while keeping user-visible renderings, charts, and captcha graphics completely sharp and undistorted.',
  },
  {
    question: 'Can anti-bot networks detect that WebGL GPU information is masked?',
    answer:
      'Standard spoofers are detected because their UNMASKED_VENDOR_WEBGL returns a fake string while the underlying shader compilation engine still exposes the actual hardware driver. MAHI Browser alters both the renderer strings and the underlying ANGLE driver parameters to maintain perfect mathematical coherence.',
  },
  {
    question: 'How does WebRTC routing prevent local IP address leaks?',
    answer:
      'MAHI Browser enforces a strict proxy-bound WebRTC policy. All STUN/TURN host candidates that would otherwise expose your local LAN IPv4 or IPv6 address are stripped at the network socket layer, ensuring third-party servers only ever receive your residential proxy address.',
  },
  {
    question: 'What is the advantage of the Camoufox Gecko engine over standard Chromium?',
    answer:
      'Camoufox is a custom C++ hardened Gecko build specifically designed to defeat modern anti-bot systems like Cloudflare Turnstile and DataDome. Because its codebase is entirely distinct from Chromium, it does not share the same Blink execution patterns that security vendors look for.',
  },
] as const;

export const metadata: Metadata = {
  title: 'Bayesian Fingerprint Spoofing & Isolation',
  description:
    'Test MAHI Browser hardware fingerprint spoofing: deterministic Canvas PRNG, WebGL ANGLE coherence, AudioContext noise, WebRTC proxy routing, and Camoufox Gecko.',
  alternates: {
    canonical: '/fingerprints',
  },
  openGraph: {
    title: 'Bayesian Fingerprint Spoofing & Isolation | MAHI Browser',
    description:
      'Deterministic Canvas PRNG, coherent WebGL ANGLE GPU signatures, proxy-bound WebRTC routing, and Camoufox C++ isolation.',
    url: `${BRAND.website}/fingerprints`,
    images: [
      {
        url: BRAND.assets.ogImage,
        width: 1200,
        height: 630,
        alt: 'MAHI Browser Fingerprint Simulator and Architecture',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Bayesian Fingerprint Spoofing & Isolation | MAHI Browser',
    description:
      'Deterministic Canvas PRNG, coherent WebGL ANGLE GPU signatures, proxy-bound WebRTC routing, and Camoufox C++ isolation.',
    images: [BRAND.assets.ogImage],
  },
};

export default function FingerprintsPage() {
  return (
    <>
      <JsonLd
        data={[
          buildFaqSchema(FINGERPRINT_FAQS),
          buildBreadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Fingerprints', path: '/fingerprints' },
          ]),
        ]}
      />
      <FingerprintsClient />
    </>
  );
}
