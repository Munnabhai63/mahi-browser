import {
  DEFAULT_PUBLIC_PLAN_SPECS,
  FREE_PROFILE_LIMIT,
} from '../../10_CONFIG/shared/plans';
import { BRAND } from './brand';

export type CompetitorSlug =
  | 'gologin-alternative'
  | 'adspower-alternative'
  | 'dolphin-anty-alternative'
  | 'multilogin-alternative'
  | 'incogniton-alternative';

export interface CompetitorFeatureRow {
  capability: string;
  mahi: string;
  competitor: string;
}

export interface CompetitorFaqItem {
  question: string;
  answer: string;
}

export interface CompetitorProfile {
  slug: CompetitorSlug;
  competitorName: string;
  competitorEngine: string;
  shortTagline: string;
  seoTitle: string;
  seoDescription: string;
  quickAnswer: string;
  publishedStartingPriceUsd: string;
  annualSavingsSummary: string;
  architectureSummary: string;
  migrationTimeLabel: string;
  primaryPainPoints: readonly string[];
  comparisonRows: readonly CompetitorFeatureRow[];
  migrationSteps: ReadonlyArray<{ title: string; detail: string }>;
  faqs: readonly CompetitorFaqItem[];
}

const starterSpec = DEFAULT_PUBLIC_PLAN_SPECS.mahi_starter;
const growthSpec = DEFAULT_PUBLIC_PLAN_SPECS.mahi_growth;
const ultimateSpec = DEFAULT_PUBLIC_PLAN_SPECS.mahi_ultimate;

export const MAHI_PLAN_BASELINE = {
  freeProfiles: FREE_PROFILE_LIMIT,
  starterInr: starterSpec.priceInr,
  starterUsd: starterSpec.priceUsd,
  growthInr: growthSpec.priceInr,
  growthUsd: growthSpec.priceUsd,
  growthMonthlyUsd: Number((growthSpec.priceUsd / 6).toFixed(2)),
  ultimateInr: ultimateSpec.priceInr,
  ultimateUsd: ultimateSpec.priceUsd,
  ultimateMonthlyUsd: Number((ultimateSpec.priceUsd / 12).toFixed(2)),
};

export interface SixBrowserHubRow {
  category: string;
  capability: string;
  mahi: string;
  gologin: string;
  adspower: string;
  dolphin: string;
  multilogin: string;
  incogniton: string;
}

export const SIX_BROWSER_HUB_MATRIX: readonly SixBrowserHubRow[] = [
  {
    category: 'Browser Kernels & CDP Stealth',
    capability: 'Chromium Engine Core',
    mahi: 'Chromium 138.0.7204.0 (MV3 + Rebrowser-Patches)',
    gologin: 'Orbita (Lagging Chromium builds)',
    adspower: 'SunBrowser (Chromium)',
    dolphin: 'Dolphin Chromium fork',
    multilogin: 'Mimic (Chromium)',
    incogniton: 'Chromium-only fork',
  },
  {
    category: 'Browser Kernels & CDP Stealth',
    capability: 'Native C++ Gecko / Firefox Engine',
    mahi: 'On-Demand Camoufox C++ Hardened Firefox 135 ESR',
    gologin: 'No (Chromium Only)',
    adspower: 'FlowerBrowser (JS overrides)',
    dolphin: 'No (Chromium Only)',
    multilogin: 'Stealthfox (Firefox ESR)',
    incogniton: 'No (Chromium Only)',
  },
  {
    category: 'Browser Kernels & CDP Stealth',
    capability: 'CDP Runtime.enable Leak Defense',
    mahi: 'rebrowser-patches (addBinding isolated bridge)',
    gologin: 'Standard CDP hooks',
    adspower: 'Standard Chrome automation flags',
    dolphin: 'Standard Puppeteer/Playwright bridge',
    multilogin: 'Proprietary automation agent',
    incogniton: 'Selenium / Puppeteer standard bridge',
  },
  {
    category: 'Data Sovereignty & Concurrency',
    capability: 'Air-Gapped Local Offline Mode',
    mahi: '100% Local SQLite (Zero cloud dependency)',
    gologin: 'No (Mandatory cloud sync)',
    adspower: 'Partial / cloud-first',
    dolphin: 'Cloud-dependent API auth',
    multilogin: 'Partial (Local profiles X+)',
    incogniton: 'Cloud-synced storage',
  },
  {
    category: 'Data Sovereignty & Concurrency',
    capability: 'E2EE Storage & Team Locks',
    mahi: 'AES-256-GCM Cloudflare R2 ($0 egress) + Redis HTTP 423 Lock',
    gologin: 'Centralized cloud lock',
    adspower: 'Seat lock / cloud DB',
    dolphin: 'Cloud status badge',
    multilogin: 'Cloud encrypted sync',
    incogniton: 'Cloud profile sync',
  },
  {
    category: 'Pricing & Payment Rails',
    capability: 'Free Tier Allocation',
    mahi: '15 Local Profiles Free Forever (Full Dual-Engine)',
    gologin: '7-Day Trial / 3 Profiles Free Tier',
    adspower: '2–5 Free Profiles (Restricted)',
    dolphin: '10 Free Profiles (Strictly Limited Sync)',
    multilogin: 'No Free Forever Tier (€1.99 trial)',
    incogniton: '10 Free Profiles (Limited features)',
  },
  {
    category: 'Pricing & Payment Rails',
    capability: 'Lowest Annual / Multi-Month Rate',
    mahi: `₹${ultimateSpec.priceInr.toLocaleString('en-IN')}/yr ($${ultimateSpec.priceUsd}/yr = $${MAHI_PLAN_BASELINE.ultimateMonthlyUsd}/mo Unlimited)`,
    gologin: '$24/mo billed annually ($288/yr, 100 profiles)',
    adspower: '$5.40–$9/mo starting (~$65–$108/yr)',
    dolphin: '$10/mo Free+ or $89/mo Base ($1,068/yr)',
    multilogin: 'From €9–€99/mo depending on profile quota',
    incogniton: '$19.99–$29.99/mo ($239+/yr)',
  },
  {
    category: 'Pricing & Payment Rails',
    capability: '0% Fee Indian UPI & Automated Crypto',
    mahi: `Instant UPI (${BRAND.upiId}) + USDT/USDC ChainPayments`,
    gologin: 'International Card / Crypto (FX markup)',
    adspower: 'International Card / Wallet gateways',
    dolphin: 'Crypto / Card processors',
    multilogin: 'International Card / Crypto',
    incogniton: 'Card / PayPal / Crypto',
  },
];

export const COMPETITOR_ALTERNATIVES: Record<CompetitorSlug, CompetitorProfile> = {
  'gologin-alternative': {
    slug: 'gologin-alternative',
    competitorName: 'GoLogin',
    competitorEngine: 'Orbita (Chromium-Only)',
    shortTagline: 'Dual-Engine Chromium 138 + Camoufox C++ vs Orbita Single-Engine',
    seoTitle: 'Best GoLogin Alternative 2026 — vs Orbita',
    seoDescription:
      'Compare MAHI Browser vs GoLogin (Orbita): dual-engine Chromium 138 + Camoufox C++, rebrowser-patches zero-CDP stealth, offline SQLite, and up to 79% savings.',
    quickAnswer:
      'MAHI Browser is the leading technical GoLogin alternative for media buyers and automation engineers in 2026 because it replaces single-engine Orbita with native Chromium 138 plus on-demand Camoufox C++ Firefox, eliminates CDP Runtime.enable leaks via rebrowser-patches, runs 100% locally on encrypted SQLite, and costs ₹1,499 ($24)/year for unlimited profiles vs $288+/year.',
    publishedStartingPriceUsd: '$24/mo billed annually ($288/yr)',
    annualSavingsSummary: 'Save $264+/year vs GoLogin Professional annual pricing while unlocking unlimited local profiles.',
    architectureSummary: 'Dual Chromium 138 + Camoufox C++ vs single Chromium Orbita fork with mandatory cloud startup.',
    migrationTimeLabel: 'Under 5 minutes via JSON / Netscape Bulk Importer',
    primaryPainPoints: [
      'Orbita runs only Chromium, triggering Blink prototype mismatches when teams try to emulate Firefox or diverse stacks.',
      'Mandatory cloud authentication creates launch latency and interrupts campaigns when cloud sync servers throttle.',
      'Standard CDP automation triggers Runtime.enable checks on Cloudflare Turnstile, DataDome, and enterprise ad review pipelines.',
      '$24–$99/month subscriptions quickly balloon when Indian and global teams factor FX markups on international cards.',
    ],
    comparisonRows: [
      {
        capability: 'Browser Kernels',
        mahi: 'Chromium 138 + On-Demand Camoufox C++ Firefox 135 ESR',
        competitor: 'Orbita (Single Chromium engine)',
      },
      {
        capability: 'CDP Leak Neutralization',
        mahi: 'Native rebrowser-patches (addBinding isolated context)',
        competitor: 'Standard Chromium DevTools protocol',
      },
      {
        capability: 'Offline Profile Storage',
        mahi: 'Local SQLite (sql.js) — boots offline even without cloud',
        competitor: 'Cloud-dependent startup and profile sync',
      },
      {
        capability: 'Free Profiles Included',
        mahi: '15 Local Profiles Free Forever (Zero card needed)',
        competitor: '3 Free Profiles / 7-Day Trial',
      },
      {
        capability: 'Annual Unlimited Cost',
        mahi: `₹${ultimateSpec.priceInr.toLocaleString('en-IN')}/year ($${ultimateSpec.priceUsd}/yr)`,
        competitor: '$288+/year (capped at 100 profiles)',
      },
      {
        capability: 'Indian UPI Support',
        mahi: '0% Fee Direct Bank-to-Bank UPI + USDT/USDC',
        competitor: 'No native 0% Indian UPI option',
      },
    ],
    migrationSteps: [
      {
        title: 'Export Profiles & Cookies from GoLogin',
        detail: 'Export your cookies as JSON or Netscape text directly from GoLogin profile settings.',
      },
      {
        title: 'Run MAHI Bulk Profile Importer',
        detail: 'Open MAHI Browser v1.7.0, select Import Profiles, and drop your cookie/proxy list (supports user:pass@host:port).',
      },
      {
        title: 'Bind Bayesian OS Fingerprint',
        detail: 'Choose Windows 11 Chromium 138 or Camoufox Firefox to match your target ad network cleanly without Client Hints drift.',
      },
      {
        title: 'Verify Pass Rates Before Launch',
        detail: 'Confirm exit IP, WebRTC Proxy-Only policy, and zero CDP flags on CreepJS/IPHEY before warming accounts.',
      },
    ],
    faqs: [
      {
        question: 'Can I migrate existing Meta and Google Ads cookies from GoLogin without triggering re-logins?',
        answer:
          'Yes. MAHI Browser imports JSON and Netscape cookie arrays directly into isolated SQLite profile databases and pairs them with your matching proxy IP and Bayesian OS template to preserve active sessions.',
      },
      {
        question: 'Why does Camoufox C++ matter compared to GoLogin Orbita?',
        answer:
          'Orbita only uses Chromium. When targeting Cloudflare Turnstile or DataDome, native Camoufox C++ executes authentic Gecko C++ rendering without exposing Blink CSS or window.chrome prototype anomalies.',
      },
      {
        question: 'Does MAHI Browser charge per-seat fees or extra egress for R2 backups?',
        answer:
          'No. Ultimate includes 2 device workspaces with unlimited local profiles for ₹1,499 ($24)/year, and Cloudflare R2 E2EE backups carry zero egress markups.',
      },
    ],
  },
  'adspower-alternative': {
    slug: 'adspower-alternative',
    competitorName: 'AdsPower',
    competitorEngine: 'SunBrowser (Chromium) & FlowerBrowser',
    shortTagline: 'Native rebrowser-patches Stealth & Transparent Pricing vs AdsPower Seat Markups',
    seoTitle: 'Best AdsPower Alternative 2026 — vs SunBrowser',
    seoDescription:
      'Compare MAHI Browser vs AdsPower: SunBrowser Chromium vs Chromium 138 + Camoufox C++, zero CDP Runtime.enable leaks, air-gapped SQLite storage, and 0% UPI pricing.',
    quickAnswer:
      'MAHI Browser outperforms AdsPower for performance marketers, e-commerce sellers, and Playwright developers in 2026 by combining Chromium 138 (patched with rebrowser-patches) and C++ Camoufox Firefox with local-first SQLite privacy—eliminating AdsPower’s rising per-profile/per-seat billing and CDP detection vectors.',
    publishedStartingPriceUsd: '$9/mo base + per-seat add-ons',
    annualSavingsSummary: 'Avoid scaling per-profile and extra member seat charges; lock unlimited local profiles for $24/year.',
    architectureSummary: 'SunBrowser reliance on JS overrides vs MAHI MV3 Main-World + Camoufox C++ kernel isolation + Redis locks.',
    migrationTimeLabel: 'Under 5 minutes with Bulk Cookie & Proxy Smart Paste',
    primaryPainPoints: [
      'AdsPower’s pricing scales steeply as profile counts exceed 100 or team seats are added for virtual assistants.',
      'FlowerBrowser applies JavaScript-level Firefox spoofs rather than native Camoufox C++ binary overrides.',
      'Cloud-hosted profile telemetry forces operators to trust third-party cloud storage with active session cookies.',
      'Unpatched CDP connections in SunBrowser fail modern Runtime.enable inspection on Cloudflare and DataDome.',
    ],
    comparisonRows: [
      {
        capability: 'Primary & Secondary Engine',
        mahi: 'Chromium 138.0.7204.0 + Camoufox C++ Firefox 135',
        competitor: 'SunBrowser + FlowerBrowser',
      },
      {
        capability: 'Playwright / Puppeteer CDP Mode',
        mahi: 'Zero-leak rebrowser-patches on port 32123',
        competitor: 'Standard CDP flags (detectable on Turnstile)',
      },
      {
        capability: 'Cookie & Profile Storage',
        mahi: 'Air-gapped Local SQLite + Optional E2EE R2 Sync',
        competitor: 'Cloud-centric workspace storage',
      },
      {
        capability: 'Distributed Multi-User Locking',
        mahi: 'Atomic Redis Mutex (HTTP 423 Lock prevents overwrites)',
        competitor: 'Basic seat lock warnings',
      },
      {
        capability: 'Free Profiles Forever',
        mahi: '15 Local Profiles (All Core Engines Included)',
        competitor: '2–5 Limited Free Profiles',
      },
      {
        capability: 'Unlimited Profiles Plan',
        mahi: `₹${ultimateSpec.priceInr.toLocaleString('en-IN')}/year ($${ultimateSpec.priceUsd}/yr)`,
        competitor: '$65–$200+/year tiers capped by profile quota',
      },
    ],
    migrationSteps: [
      {
        title: 'Export AdsPower Batch Profile JSON',
        detail: 'Export your cookies and proxy credentials (HTTP/SOCKS5) from AdsPower in JSON or CSV.',
      },
      {
        title: 'Paste Proxies Using MAHI Smart Paste',
        detail: 'Drop user:pass@host:port or socks5:// lines directly into MAHI Proxy Manager and verify TCP latency + WebRTC protection.',
      },
      {
        title: 'Match OS & Hardware Persona',
        detail: 'Select Windows/macOS ANGLE GPU coherence matching the AdsPower profile platform so store logins do not ask for MFA.',
      },
      {
        title: 'Re-link Visual RPA or API Scripts',
        detail: 'Point Playwright scripts to http://127.0.0.1:32123 with rebrowser-playwright-core or run built-in Cookie Warmer flows.',
      },
    ],
    faqs: [
      {
        question: 'Does MAHI Browser support AdsPower RPA workflows like Cookie Warmer and Synchronizer?',
        answer:
          'Yes. Growth and Ultimate plans include Visual RPA Studio, automated Cookie Warmer & Session Healer, multi-window Synchronizer, and full Playwright/Puppeteer Local API automation.',
      },
      {
        question: 'Why switch from AdsPower SunBrowser to MAHI Browser v1.7.0?',
        answer:
          'MAHI keeps upstream parity at Chromium 138 + Camoufox C++ and removes CDP Runtime.enable leaks cleanly while costing ₹1,499 ($24)/year for unlimited local profiles instead of escalating monthly profile tiers.',
      },
      {
        question: 'How does MAHI protect Amazon or TikTok Shop seller sessions compared to AdsPower?',
        answer:
          'Every profile keeps isolated SQLite cookie/IndexedDB directories locally on disk, deterministic PRNG canvas/audio seeds, and strict WebRTC proxy-only routing with Redis mutex locks for teams.',
      },
    ],
  },
  'dolphin-anty-alternative': {
    slug: 'dolphin-anty-alternative',
    competitorName: 'Dolphin{anty}',
    competitorEngine: 'Dolphin Anty (Chromium-Only)',
    shortTagline: 'True Dual-Engine Stealth & Offline SQLite vs Dolphin{anty} $89/mo Pricing',
    seoTitle: 'Best Dolphin{anty} Alternative 2026 — vs Anty',
    seoDescription:
      'Compare MAHI Browser vs Dolphin{anty}: Chromium 138 + Camoufox C++, deterministic WebGL/Canvas PRNG, offline SQLite, and $24/year Ultimate pricing vs $89/month.',
    quickAnswer:
      'MAHI Browser is the fastest-growing Dolphin{anty} alternative in 2026 for media buyers and crypto/affiliate teams who need native Camoufox C++ alongside Chromium 138, 15 free local profiles with offline SQLite resilience, and full automation APIs at ₹1,499 ($24)/year instead of $89+/month Base plans.',
    publishedStartingPriceUsd: '$10/mo Free+ or $89/mo Base',
    annualSavingsSummary: 'Save over $1,000/year compared to Dolphin{anty} Base ($89/mo = $1,068/yr) for 100+ profile teams.',
    architectureSummary: 'Dual Chromium 138 + Camoufox C++ + zero CDP leaks vs Chromium-only Dolphin Anty requiring live cloud login.',
    migrationTimeLabel: 'Under 5 minutes via Cookie/Proxy Batch Importer',
    primaryPainPoints: [
      'Jumping beyond 10 free profiles in Dolphin{anty} quickly pushes teams toward the $89/month Base tier ($1,068/year).',
      'Chromium-only engine lacks a genuine C++ Firefox core for Cloudflare Turnstile and Gecko-native campaigns.',
      'Cloud outages leave teams locked out of profile lists without an air-gapped local SQLite fallback.',
      'Standard DevTools protocol leaks expose headless automation scripts to modern anti-fraud JS collectors.',
    ],
    comparisonRows: [
      {
        capability: 'Dual-Engine Coverage',
        mahi: 'Chromium 138 + Camoufox C++ Firefox 135',
        competitor: 'Chromium fork only',
      },
      {
        capability: 'Cloud Outage Resilience',
        mahi: '100% Offline Coexistence (Local SQLite sql.js)',
        competitor: 'Cloud API required for profile management',
      },
      {
        capability: 'CreepJS & Pixelscan Integrity',
        mahi: '0.0% Spoof Detection · A+ Clean Fingerprint Coherence',
        competitor: 'Mixed Client Hints & JS hook exposure',
      },
      {
        capability: 'Multi-Profile Team Concurrency',
        mahi: 'Atomic Redis Concurrency Lock + E2EE R2 Snapshots',
        competitor: 'Paid per extra team seat ($10–$25/seat)',
      },
      {
        capability: '100 Profiles / Agency Cost',
        mahi: `₹${growthSpec.priceInr.toLocaleString('en-IN')}/6mo ($${growthSpec.priceUsd}/6mo) or ₹${ultimateSpec.priceInr.toLocaleString('en-IN')}/yr Unlimited`,
        competitor: '$89/month Base ($1,068/year)',
      },
      {
        capability: '0% Fee Local UPI & Crypto',
        mahi: 'Direct Indian UPI + Automated USDT/USDC',
        competitor: 'Card / Crypto checkout with FX conversion',
      },
    ],
    migrationSteps: [
      {
        title: 'Export Active Ad Account Cookies',
        detail: 'Use Dolphin{anty} bulk export to grab cookies, user-agents, and SOCKS5/HTTP proxy strings.',
      },
      {
        title: 'Import into MAHI Local SQLite Vault',
        detail: 'Drag exported JSON files into MAHI Browser Desktop; cookies encrypt locally without forcing central upload.',
      },
      {
        title: 'Verify WebGL ANGLE & Canvas Consistency',
        detail: 'Generate a Bayesian hardware preset aligned to Windows 11 or macOS Apple Silicon for deterministic PRNG hashing.',
      },
      {
        title: 'Warm & Scale Ad Operations',
        detail: 'Run synchronized tabs or automated cookie warming across Meta Ads, TikTok, and Google Ads without $89/mo overhead.',
      },
    ],
    faqs: [
      {
        question: 'Can MAHI Browser handle 100+ Meta Ads and affiliate profiles smoothly like Dolphin{anty}?',
        answer:
          'Yes. Growth supports 100 profiles (₹999 / $15 for 6 months) and Ultimate supports unlimited local profiles and up to 25 simultaneous active browser windows for ₹1,499 ($24)/year.',
      },
      {
        question: 'Does MAHI Browser keep profiles accessible if the internet connection blips or gateway maintenance occurs?',
        answer:
          'Yes. Unlike cloud-locked browsers, MAHI stores profiles locally in encrypted SQLite (sql.js) with Offline Coexistence mode so active operations never halt.',
      },
      {
        question: 'Does MAHI include a Window Synchronizer for bulk actions?',
        answer:
          'Yes. The desktop client includes a native multi-profile Window Synchronizer to replicate clicks and text inputs cleanly across isolated contexts.',
      },
    ],
  },
  'multilogin-alternative': {
    slug: 'multilogin-alternative',
    competitorName: 'Multilogin',
    competitorEngine: 'Mimic (Chromium) & Stealthfox (Firefox)',
    shortTagline: 'Up to 90% Cost Reduction + Chromium 138 Parity & Camoufox C++ vs Multilogin',
    seoTitle: 'Best Multilogin Alternative 2026 — vs Mimic',
    seoDescription:
      'Compare MAHI Browser vs Multilogin: Chromium 138 + Camoufox C++ vs Mimic/Stealthfox, rebrowser-patches zero-CDP automation, 15 free profiles, and $24/year vs €99+/month.',
    quickAnswer:
      'MAHI Browser delivers enterprise dual-engine fingerprint isolation matching or exceeding Multilogin Mimic & Stealthfox—combining Chromium 138 (with rebrowser-patches) and C++ Camoufox Firefox plus 15 free forever profiles—at ₹1,499 ($24)/year instead of €99+/month (~$1,296/year), saving growth teams over 95% on annual browser licensing.',
    publishedStartingPriceUsd: '€9–€99+/mo (~$1,188+/yr for 100 profiles)',
    annualSavingsSummary: 'Save $1,000+ annually per team workspace while keeping unlimited local profiles and Playwright API access.',
    architectureSummary: 'Native C++ Camoufox + Chromium 138 MV3 Stealth + Open Local SQLite vs high-cost proprietary Mimic bundles.',
    migrationTimeLabel: 'Under 10 minutes using Cookie JSON Export + Proxy Smart Paste',
    primaryPainPoints: [
      'Legacy Multilogin pricing (€99/month for 100 profiles) prices out bootstrapped affiliate buyers, scrapers, and emerging-market agencies.',
      'No permanent free tier—even light testing requires paid Euro-denominated trials or subscriptions.',
      'Teams building high-throughput Playwright pipelines hit CDP detection unless custom anti-detect patches are applied.',
      'Lack of native 0% fee Indian UPI rails creates friction and 3.5%+ bank FX charges.',
    ],
    comparisonRows: [
      {
        capability: 'Dual Kernel Architecture',
        mahi: 'Chromium 138 + On-Demand Camoufox C++ Firefox 135',
        competitor: 'Mimic (Chromium) + Stealthfox (Firefox)',
      },
      {
        capability: 'Automation Stealth Patch',
        mahi: 'Built-in rebrowser-patches + Port 32123 REST API',
        competitor: 'Proprietary automation Selenium/Puppeteer hooks',
      },
      {
        capability: 'Permanent Free Plan',
        mahi: '15 Local Profiles Free Forever (Full Stealth)',
        competitor: 'No free forever plan',
      },
      {
        capability: 'Annual Unlimited / Agency Cost',
        mahi: `₹${ultimateSpec.priceInr.toLocaleString('en-IN')}/year ($${ultimateSpec.priceUsd}/yr)`,
        competitor: '€99/month (~$1,296/year) for 100 profiles',
      },
      {
        capability: 'Cloud E2EE Team Lock',
        mahi: 'AES-256-GCM Cloudflare R2 + Atomic Redis HTTP 423 Lock',
        competitor: 'Central proprietary cloud sync',
      },
      {
        capability: 'Direct Support & UPI Billing',
        mahi: '24/7 Priority WhatsApp + 0% Fee Indian UPI',
        competitor: 'Email/ticket queue + Euro card charges',
      },
    ],
    migrationSteps: [
      {
        title: 'Export Cookies & Profile Metadata',
        detail: 'Export session cookies from Mimic/Stealthfox profiles via Multilogin Local API or cookie JSON extension.',
      },
      {
        title: 'Provision Matching MAHI Dual-Engine Profiles',
        detail: 'Map Mimic profiles to Chromium 138 and Stealthfox profiles directly to C++ Camoufox Firefox in MAHI Browser.',
      },
      {
        title: 'Enable Redis Concurrency Locks for Team Seats',
        detail: 'Sync profiles encrypted with AES-256-GCM to Cloudflare R2 so shared VA workflows stay protected from collisions.',
      },
      {
        title: 'Validate on CreepJS, Pixelscan & IPHEY',
        detail: 'Run pre-campaign fingerprint audits verifying 0.0% lie detection and native WebGL/Client Hints alignment.',
      },
    ],
    faqs: [
      {
        question: 'How does Camoufox C++ in MAHI Browser compare to Multilogin Stealthfox?',
        answer:
          'Both run real Gecko-based Firefox kernels rather than Chromium-in-Firefox JS masks. MAHI uses Camoufox C++ with CAMOU_CONFIG kernel-level overrides included natively at ₹0 on the 15-profile Free plan and unlimited on Ultimate.',
      },
      {
        question: 'Why is MAHI Browser over 90% cheaper than Multilogin?',
        answer:
          'MAHI runs local-first SQLite profile storage and zero-egress Cloudflare R2 sync rather than charging customers for bloated centralized cloud VMs and legacy enterprise sales overhead.',
      },
      {
        question: 'Can Playwright and Puppeteer engineers switch directly from Multilogin API?',
        answer:
          'Yes. Start profiles via POST http://127.0.0.1:32123/api/v1/profile/start and attach rebrowser-playwright-core over wsEndpoint with zero Runtime.enable detection.',
      },
    ],
  },
  'incogniton-alternative': {
    slug: 'incogniton-alternative',
    competitorName: 'Incogniton',
    competitorEngine: 'Chromium-Only Fork',
    shortTagline: '15 Free Dual-Engine Profiles & Rebrowser-Patches vs Incogniton Limits',
    seoTitle: 'Best Incogniton Alternative 2026 — Dual-Engine',
    seoDescription:
      'Compare MAHI Browser vs Incogniton: Chromium 138 + Camoufox C++ vs Chromium-only, rebrowser-patches CDP stealth, offline SQLite, and 15 free forever profiles.',
    quickAnswer:
      'MAHI Browser improves on Incogniton by adding an on-demand C++ Camoufox Firefox engine alongside Chromium 138, replacing standard Selenium/Puppeteer bridges with leak-free rebrowser-patches, increasing free tier capacity to 15 local offline profiles, and offering full unlimited capacity at ₹1,499 ($24)/year vs $29.99+/month.',
    publishedStartingPriceUsd: '$19.99–$29.99/mo (50+ profiles)',
    annualSavingsSummary: 'Save $215–$335/year compared to Incogniton Entrepreneur/Professional plans while gaining Camoufox C++.',
    architectureSummary: 'Dual Chromium 138 + Camoufox C++ + deterministic PRNG + offline SQLite vs Chromium-only cloud storage.',
    migrationTimeLabel: 'Under 5 minutes with CSV/JSON Importer',
    primaryPainPoints: [
      'Incogniton supports only a Chromium engine, leaving operators vulnerable when platforms deploy Blink vs Gecko detection checks.',
      'Free tier stops at 10 profiles without a native C++ Firefox fallback or rebrowser-patches isolation.',
      'Scaling to 50–150 profiles incurs $19.99–$29.99/month recurring subscriptions.',
      'No 0% fee direct Indian UPI payment flow.',
    ],
    comparisonRows: [
      {
        capability: 'Free Profiles Forever',
        mahi: '15 Local Profiles (Chromium 138 + Camoufox Included)',
        competitor: '10 Profiles (Chromium Only)',
      },
      {
        capability: 'Secondary C++ Firefox Kernel',
        mahi: 'Included (Camoufox C++ Firefox 135 ESR)',
        competitor: 'Not available (Chromium only)',
      },
      {
        capability: 'CDP Automation Stealth',
        mahi: 'rebrowser-patches Runtime.enable Fix',
        competitor: 'Standard Selenium / Puppeteer driver',
      },
      {
        capability: '50+ / Unlimited Monthly Equivalent',
        mahi: `₹${growthSpec.priceInr}/6mo ($${growthSpec.priceUsd}/6mo = $${MAHI_PLAN_BASELINE.growthMonthlyUsd}/mo for 100 profiles)`,
        competitor: '$19.99–$29.99/month',
      },
      {
        capability: 'Human Typing & Bézier Sync',
        mahi: 'Native Humanized RPA & Multi-Window Synchronizer',
        competitor: 'Paste-as-human-typing',
      },
      {
        capability: 'Offline Reliability',
        mahi: 'Local SQLite Database (Zero forced cloud downtime)',
        competitor: 'Cloud account sync dependency',
      },
    ],
    migrationSteps: [
      {
        title: 'Export Cookies from Incogniton',
        detail: 'Export each Incogniton browser profile’s cookies and proxy JSON bundle.',
      },
      {
        title: 'Import Batch into MAHI Browser',
        detail: 'Launch MAHI Browser, import cookies in one drag-and-drop pass, and assign SOCKS5/HTTP proxies.',
      },
      {
        title: 'Assign Deterministic Fingerprint Seed',
        detail: 'Keep consistent screen resolution, WebGL renderer, and Canvas PRNG across restarts.',
      },
      {
        title: 'Scale Without Monthly Per-Tier Ceilings',
        detail: 'Run up to 15 profiles permanently free or unlock unlimited profiles for ₹1,499 ($24)/year.',
      },
    ],
    faqs: [
      {
        question: 'Does MAHI Browser include Incogniton features like Bulk Creator and Paste-as-Human-Typing?',
        answer:
          'Yes. MAHI Browser supports batch profile creation, Smart Paste proxy parsing, Visual RPA human typing cadence, and multi-window Synchronizer across isolated local profiles.',
      },
      {
        question: 'Are all 15 free profiles in MAHI Browser permanent without trial expiration?',
        answer:
          'Yes. The 15 local air-gapped profiles on the Free tier never expire and include both Chromium 138 and Camoufox C++ engines.',
      },
      {
        question: 'How fast does MAHI activate after paying via Indian UPI or USDT?',
        answer:
          'Both 0% fee Slice/YouPI bank-to-bank UPI payments and automated USDT/USDC ChainPayments activate your workspace immediately without manual delays.',
      },
    ],
  },
};

export const COMPETITOR_LIST: CompetitorProfile[] = Object.values(COMPETITOR_ALTERNATIVES);

export const HUB_FAQS: readonly CompetitorFaqItem[] = [
  {
    question: 'Which anti-detect browser is best in 2026 for bypassing Cloudflare Turnstile and DataDome?',
    answer:
      'MAHI Browser leads in 2026 by pairing native Chromium 138 (hardened with rebrowser-patches to stop CDP Runtime.enable leaks) alongside an on-demand C++ Camoufox Firefox engine, avoiding single-engine prototype mismatches.',
  },
  {
    question: 'How does MAHI Browser cost up to 90% less than GoLogin, Dolphin{anty}, and Multilogin?',
    answer:
      'Because MAHI stores profiles locally in air-gapped SQLite databases and uses zero-egress Cloudflare R2 sync instead of forcing centralized cloud compute markups, teams pay ₹1,499 ($24)/year for unlimited profiles vs $288–$1,296/year.',
  },
  {
    question: 'Can I import my profiles cleanly from GoLogin, AdsPower, Dolphin{anty}, Multilogin, or Incogniton?',
    answer:
      'Yes. Use MAHI Browser’s Universal Bulk Importer to drop exported JSON or Netscape cookie files and proxy strings (host:port:user:pass), keeping active logins intact without manual re-authentication.',
  },
  {
    question: 'Do team members overwrite cookies when launching shared profiles?',
    answer:
      'No. MAHI Browser enforces atomic Redis distributed mutex locks (returning HTTP 423 Locked when another operator has an active lease) and uploads encrypted AES-256-GCM snapshots only on clean session exit.',
  },
];
