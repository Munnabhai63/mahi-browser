export type UseCaseSlug =
  | 'affiliate-marketing-media-buying'
  | 'ecommerce-multi-store'
  | 'crypto-web3-airdrops'
  | 'web-scraping-automation'
  | 'agencies-team-workspaces';

export interface UseCaseWorkflowSpec {
  layer: string;
  recommendation: string;
  reason: string;
}

export interface UseCaseFaq {
  question: string;
  answer: string;
}

export interface UseCasePillar {
  slug: UseCaseSlug;
  badge: string;
  name: string;
  shortTitle: string;
  headline: string;
  seoTitle: string;
  seoDescription: string;
  directAnswer: string;
  recommendedEngine: string;
  targetPlatforms: readonly string[];
  risksSolved: readonly string[];
  configSpecs: readonly UseCaseWorkflowSpec[];
  codeSnippetTitle: string;
  codeSnippetLanguage: string;
  codeSnippet: string;
  faqs: readonly UseCaseFaq[];
  relatedDocsPath: string;
  relatedDocsLabel: string;
}

export const USE_CASE_PILLARS: Record<UseCaseSlug, UseCasePillar> = {
  'affiliate-marketing-media-buying': {
    slug: 'affiliate-marketing-media-buying',
    badge: 'MEDIA BUYING & PERFORMANCE',
    name: 'Affiliate Marketing & Media Buying',
    shortTitle: 'Affiliate & Ad Accounts',
    headline: 'Scale Meta, Google & TikTok Ad Accounts Without Checkpoint Waves',
    seoTitle: 'Affiliate Marketing & Media Buying Browser',
    seoDescription:
      'Run hundreds of isolated Meta Ads, Google Ads, and TikTok Ads accounts cleanly with MAHI Browser Chromium 138, Proxy-Only WebRTC, Cookie Warmer, and Bayesian GPU seeds.',
    directAnswer:
      'Media buyers use MAHI Browser to separate every Business Manager and ad account inside an isolated SQLite container backed by matched Windows/macOS Client Hints, deterministic Canvas/WebGL PRNG noise, Proxy-Only WebRTC, and automated Cookie Warming—preventing hardware cross-linking across high-spend Meta, Google, and TikTok accounts.',
    recommendedEngine: 'Chromium 138 (MV3 Main-World Stealth + Rebrowser-Patches)',
    targetPlatforms: ['Meta Ads / Business Manager', 'Google Ads', 'TikTok Ads', 'Taboola & Outbrain'],
    risksSolved: [
      'Chain bans caused by shared browser storage, persistent IndexedDB identifiers, or mismatched sec-ch-ua Client Hints.',
      'WebRTC STUN/TURN local IP exposure leaking a media buyer’s home or agency ISP behind a 4G/5G mobile proxy.',
      'Fresh profiles triggering verification locks because zero natural first-party cookie history exists before ad creation.',
      'Teammate cookie overwrites when multiple buyers manage shared agency BM assets across timezones.',
    ],
    configSpecs: [
      {
        layer: 'Browser Engine',
        recommendation: 'Chromium 138.0.7204.0',
        reason: 'Matches modern consumer Blink Chrome traffic monitored by Meta and Google ad risk pipelines.',
      },
      {
        layer: 'Proxy & WebRTC',
        recommendation: 'Dedicated 4G/5G Mobile or ISP Static + Proxy-Only WebRTC',
        reason: 'Strips local LAN STUN host candidates while keeping session ASN aligned with billing country.',
      },
      {
        layer: 'Hardware Entropy',
        recommendation: 'Bayesian OS Generator (Win11 / Apple M1–M3)',
        reason: 'Correlates GPU ANGLE renderer strings, screen resolution, CPU cores, and system typography.',
      },
      {
        layer: 'Pre-Spend Warmup',
        recommendation: 'Built-In Cookie Warmer + Bézier Human Delays',
        reason: 'Populates realistic publisher/search cookies safely inside encrypted local SQLite storage.',
      },
    ],
    codeSnippetTitle: 'Start Warmup Campaign Profile via Local REST API',
    codeSnippetLanguage: 'bash',
    codeSnippet: `curl -X POST http://127.0.0.1:32123/api/v1/profile/start \\
  -H "Content-Type: application/json" \\
  -H "X-MAHI-Key: $MAHI_LOCAL_API_KEY" \\
  -d '{"profileId":"fb-bm-tier1-042","engine":"chromium","webrtcPolicy":"proxy_only"}'`,
    faqs: [
      {
        question: 'Which engine should affiliate buyers select for Meta Ads and Google Ads?',
        answer:
          'Select Chromium 138 for Meta Ads, Google Ads, and TikTok Ads so navigator.userAgentData, Blink CSS metrics, and V8 runtime timing match real Chrome desktop traffic. Switch to Camoufox C++ for affiliate tracking cloakers or Cloudflare-heavy offer portals.',
      },
      {
        question: 'How does MAHI Browser stop Business Manager cross-bans?',
        answer:
          'Each profile receives its own air-gapped SQLite storage directory, deterministic Canvas/Audio PRNG seed, isolated proxy tunnel, and hardware signature so platforms cannot correlate accounts on one workstation.',
      },
      {
        question: 'Can media buyers delegate profile launching to VAs without giving away cookies or passwords?',
        answer:
          'Yes. Assign teammates the LAUNCHER role inside Team Workspaces so they can start and operate profiles protected by Redis HTTP 423 locks without exporting cookies or proxy credentials.',
      },
    ],
    relatedDocsPath: '/docs/proxy-configuration',
    relatedDocsLabel: 'Proxy & WebRTC Setup Docs',
  },
  'ecommerce-multi-store': {
    slug: 'ecommerce-multi-store',
    badge: 'E-COMMERCE & MARKETPLACES',
    name: 'E-Commerce Multi-Store Management',
    shortTitle: 'Amazon, Shopify & Multi-Store',
    headline: 'Operate Multiple Seller Centrals & Brand Storefronts Without Account Linking',
    seoTitle: 'E-Commerce Multi-Store Anti-Detect Browser',
    seoDescription:
      'Isolate Amazon Seller Central, Shopify Partners, eBay, Etsy, Flipkart, and Meesho seller accounts with air-gapped SQLite storage, static residential proxies, and Redis RBAC locks.',
    directAnswer:
      'E-commerce brands and marketplace aggregators deploy MAHI Browser to enforce strict hardware, proxy, and storage boundaries between independent seller accounts on Amazon, Shopify, eBay, Flipkart, and Etsy—eliminating multi-store suspension risk while letting fulfillment staff collaborate safely via Redis concurrency locks.',
    recommendedEngine: 'Chromium 138 (Static Windows 11 or macOS Persona)',
    targetPlatforms: ['Amazon Seller Central', 'Shopify Partners & Stores', 'eBay & Etsy', 'Flipkart & Meesho'],
    risksSolved: [
      'Automated marketplace suspension triggered when multiple seller stores share WebGL vendor fingerprints, font lists, or local subnet IP leaks.',
      'Order fulfillment staff accidentally logging into two merchant accounts from overlapping cloud tabs or unpinned Chrome profiles.',
      'Accidental concurrent edits corrupting active 2FA session cookies during inventory sync.',
      'High per-seat SaaS costs on legacy tools when brand aggregators maintain dozens of regional storefronts.',
    ],
    configSpecs: [
      {
        layer: 'Session Persistence',
        recommendation: 'Air-Gapped Local SQLite + Optional E2EE R2 Sync',
        reason: 'Retains trusted 2FA device tokens locally without re-prompting SMS/authenticator codes daily.',
      },
      {
        layer: 'Proxy Topology',
        recommendation: '1:1 Dedicated Static ISP / Residential Proxy per Store',
        reason: 'Keeps payout IP ASN constant so marketplace fraud engines never flag suspicious IP hops.',
      },
      {
        layer: 'Team Governance',
        recommendation: 'RBAC (OWNER / ADMIN / LAUNCHER) + Redis HTTP 423 Mutex',
        reason: 'Grants VA fulfillment teams launch-only access with zero risk of dual-operator collision.',
      },
      {
        layer: 'Fingerprint Stability',
        recommendation: 'Deterministic Per-Profile PRNG Seed',
        reason: 'Preserves identical hardware and canvas hash across months of merchant dashboard logins.',
      },
    ],
    codeSnippetTitle: 'Verify Store Proxy Health Before Launching Seller Central',
    codeSnippetLanguage: 'text',
    codeSnippet: `# Smart Paste Format Supported in MAHI Proxy Manager:
socks5://store_uk_01:secure_pass@uk-isp.residential.example:1080
# Recommended Profile Flags:
Engine: Chromium 138 | WebRTC: Proxy Only | Canvas Seed: Fixed Profile PRNG`,
    faqs: [
      {
        question: 'Will MAHI Browser trigger repeated 2FA verification on Amazon Seller Central or Shopify?',
        answer:
          'No. Deterministic PRNG seeds keep your canvas, WebGL, AudioContext, and persistent SQLite cookies stable across launches, paired with a consistent static ISP proxy.',
      },
      {
        question: 'Can regional fulfillment assistants access only their assigned store profiles?',
        answer:
          'Yes. Workspace role controls limit staff to assigned workspace folders with LAUNCHER permissions, keeping credentials and raw session exports restricted.',
      },
      {
        question: 'What happens if two employees click Launch on the same store profile?',
        answer:
          'MAHI Browser’s Redis distributed mutex returns an immediate lock busy indicator (HTTP 423) to the second user until the first operator closes the session cleanly.',
      },
    ],
    relatedDocsPath: '/docs/team-workspaces',
    relatedDocsLabel: 'RBAC & Redis Lock Docs',
  },
  'crypto-web3-airdrops': {
    slug: 'crypto-web3-airdrops',
    badge: 'WEB3, TESTNETS & WALLET ISOLATION',
    name: 'Crypto & Web3 Airdrop Operations',
    shortTitle: 'Crypto & Web3 Isolation',
    headline: 'Prevent Sybil Clustering Across Isolated Wallet Environments',
    seoTitle: 'Crypto & Web3 Multi-Wallet Anti-Detect Browser',
    seoDescription:
      'Isolate MetaMask, Phantom, Rabby, and Web3 quests against Sybil clustering using MAHI Browser Disabled WebRTC, local SQLite air-gap, and synchronized actions.',
    directAnswer:
      'Web3 researchers and airdrop operators isolate MetaMask, Phantom, and Rabby extensions inside MAHI Browser’s local air-gapped SQLite containers with WebRTC disabled, paired proxies, deterministic OS personas, and zero external telemetry—preventing front-end wallet trackers and quest portals from clustering accounts by device entropy.',
    recommendedEngine: 'Chromium 138 (MV3 Extension Isolation) + Optional Camoufox for Discord/Quest Frontends',
    targetPlatforms: ['MetaMask / Rabby / Phantom', 'Galxe & Layer3 Quests', 'RPC Frontends', 'CEX Multi-Desk'],
    risksSolved: [
      'Front-end anti-Sybil scripts correlating wallet addresses that share identical Canvas hashes, AudioContext floats, or screen dimensions.',
      'Cloud sync providers storing browser extension vaults (IndexedDB/leveldb) on third-party remote servers.',
      'WebRTC STUN packets exposing host LAN IPs when signing transactions behind residential proxies.',
      'Manual repetition fatigue across 25+ testnet quest interfaces without unified Window Synchronizer.',
    ],
    configSpecs: [
      {
        layer: 'WebRTC Policy',
        recommendation: 'Disabled (media.peerconnection.enabled = false)',
        reason: 'Blocks all STUN/TURN peer candidates outright for maximum IP privacy during dApp connections.',
      },
      {
        layer: 'Storage Isolation',
        recommendation: '100% Air-Gapped Local SQLite Vault',
        reason: 'Wallet IndexedDB storage never leaves your encrypted local workstation unless R2 sync is explicitly enabled.',
      },
      {
        layer: 'Hardware Signature',
        recommendation: 'Bayesian Windows/macOS Desktop Personas',
        reason: 'Produces realistic GPU/display combinations matching consumer wallet users rather than synthetic VMs.',
      },
      {
        layer: 'Bulk Workflow',
        recommendation: 'Built-In Window Synchronizer',
        reason: 'Mirrors controlled manual navigation across selected wallet profiles cleanly.',
      },
    ],
    codeSnippetTitle: 'Recommended Privacy Profile Baseline for Web3 Wallets',
    codeSnippetLanguage: 'json',
    codeSnippet: `{
  "engine": "chromium",
  "webrtcPolicy": "disabled",
  "canvasMode": "deterministic_noise",
  "audioContextMode": "deterministic_noise",
  "storageMode": "local_air_gapped_sqlite"
}`,
    faqs: [
      {
        question: 'Are Web3 browser extensions stored on MAHI cloud servers?',
        answer:
          'Never by default. MAHI Browser stores extension vaults, IndexedDB state, and cookies locally on your machine using air-gapped SQLite storage. Optional cloud backup uses client-side AES-256-GCM encryption.',
      },
      {
        question: 'Does Disabled WebRTC break dApp wallet extensions like MetaMask or Phantom?',
        answer:
          'No. Browser wallet extensions communicate over RPC HTTPS/WebSocket endpoints inside isolated extension storage rather than WebRTC peer connections.',
      },
      {
        question: 'Can I synchronize repetitive clicks across multiple testnet tabs?',
        answer:
          'Yes. The built-in desktop Window Synchronizer lets you select a master window and replicate keyboard/click actions selectively across slave windows.',
      },
    ],
    relatedDocsPath: '/docs/anti-detect-fingerprinting',
    relatedDocsLabel: 'Fingerprint & WebRTC Architecture',
  },
  'web-scraping-automation': {
    slug: 'web-scraping-automation',
    badge: 'ENGINEERS & DATA EXTRACTION',
    name: 'Undetectable Web Scraping & Automation',
    shortTitle: 'Playwright & Camoufox Scraping',
    headline: 'Eliminate CDP Runtime.enable Leaks & Bypass Turnstile at Scale',
    seoTitle: 'Undetectable Web Scraping Browser — Rebrowser + Camoufox',
    seoDescription:
      'Run Playwright and Puppeteer stealth automation without CDP Runtime.enable leaks via MAHI Browser Chromium 138 (rebrowser-patches), Camoufox C++, and local API port 32123.',
    directAnswer:
      'Data engineers use MAHI Browser to automate Playwright and Puppeteer over port 32123 without triggering CDP Runtime.enable leaks—pairing rebrowser-patches isolated addBinding contexts on Chromium 138 with on-demand Camoufox C++ Firefox to bypass Cloudflare Turnstile, DataDome, and Akamai defenses.',
    recommendedEngine: 'Camoufox C++ (Turnstile/DataDome) or Chromium 138 + rebrowser-patches',
    targetPlatforms: ['Playwright & rebrowser-playwright-core', 'Puppeteer', 'Cloudflare Turnstile & DataDome', 'Market & Price Feeds'],
    risksSolved: [
      'Standard Playwright/Puppeteer sessions leaking Runtime.enable execution contexts immediately upon page load.',
      'Navigator.webdriver or prototype getter shims failing Function.prototype.toString native code inspections.',
      'Linux server/container headless scrapers emitting synthetic SwiftShader WebGL signatures.',
      'High cost per scraping concurrency seat in commercial cloud anti-detect platforms.',
    ],
    configSpecs: [
      {
        layer: 'CDP Patch Mode',
        recommendation: 'rebrowser-patches (addBinding isolated bridge)',
        reason: 'Prevents target-page JS from detecting V8 background debugger binding creation.',
      },
      {
        layer: 'Dual Engine Fallback',
        recommendation: 'Camoufox C++ Firefox 135 ESR via CAMOU_CONFIG',
        reason: 'Completely bypasses Chromium-specific WAF signatures with native Gecko C++ rendering.',
      },
      {
        layer: 'Control Plane API',
        recommendation: 'Authenticated Local HTTP API (127.0.0.1:32123)',
        reason: 'Returns isolated debugPort and wsEndpoint on demand for parallel Node.js or Python workers.',
      },
      {
        layer: 'Human Emulation',
        recommendation: 'Bézier Mouse Curves + Visual RPA Studio',
        reason: 'Replaces instant linear pointer jumps with realistic human movement trajectories.',
      },
    ],
    codeSnippetTitle: 'Connect rebrowser-playwright-core Without Runtime.enable Leaks',
    codeSnippetLanguage: 'typescript',
    codeSnippet: `import { chromium } from 'rebrowser-playwright-core';

const res = await fetch('http://127.0.0.1:32123/api/v1/profile/start', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-MAHI-Key': process.env.MAHI_KEY! },
  body: JSON.stringify({ profileId: 'scraper-worker-07' }),
});
const { wsEndpoint } = await res.json();
const browser = await chromium.connectOverCDP(wsEndpoint);
const page = browser.contexts()[0].pages()[0];
await page.goto('https://nowsecure.nl', { waitUntil: 'domcontentloaded' });`,
    faqs: [
      {
        question: 'Does MAHI Browser work with Playwright and Python Playwright?',
        answer:
          'Yes. Any Playwright (Node.js/Python) or Puppeteer client can launch a profile via POST http://127.0.0.1:32123/api/v1/profile/start and attach directly using the returned wsEndpoint.',
      },
      {
        question: 'When should scrapers choose Camoufox over Chromium 138?',
        answer:
          'Use Camoufox C++ when scraping properties protected by strict Cloudflare Turnstile JS challenges or DataDome, where authentic non-Blink Gecko execution avoids Chromium detector heuristics.',
      },
      {
        question: 'Are API endpoints available on the Growth and Ultimate tiers?',
        answer:
          'Yes. Full Playwright/Puppeteer Remote & Local API automation is unlocked on Growth (₹999 / $15 for 6 months) and Ultimate (₹1,499 / $24 for 1 year).',
      },
    ],
    relatedDocsPath: '/docs/automation-api',
    relatedDocsLabel: 'Local API & Playwright Docs',
  },
  'agencies-team-workspaces': {
    slug: 'agencies-team-workspaces',
    badge: 'AGENCY FLEET GOVERNANCE',
    name: 'Agencies & Distributed Team Workspaces',
    shortTitle: 'Agencies & Team Sync',
    headline: 'Collaborate Across Media Buyers & VAs With Zero Collisions or Egress Fees',
    seoTitle: 'Agency Anti-Detect Browser — RBAC & Redis Locks',
    seoDescription:
      'Give agencies and VAs safe multi-profile collaboration using MAHI Browser RBAC permissions, atomic Redis HTTP 423 concurrency locks, and AES-256-GCM Cloudflare R2 storage.',
    directAnswer:
      'Performance agencies and distributed operations teams standardize on MAHI Browser to enforce RBAC permissions (Owner, Admin, Member, Launcher), prevent two operators from launching the same profile via atomic Redis HTTP 423 concurrency locks, and sync client-side AES-256-GCM encrypted snapshots over zero-egress Cloudflare R2.',
    recommendedEngine: 'Dual-Engine Shared Fleet (Chromium 138 + Camoufox C++ with R2 Sync)',
    targetPlatforms: ['Distributed Media Buying Teams', 'Vaulted VA Operations', 'Multi-Client Ad Agencies', 'SOC-Conscious Ops'],
    risksSolved: [
      'Session cookie overwrites and checkpoint locks when two remote team members open one account simultaneously.',
      'Plaintext password and cookie theft when contractors only need one-click browser execution.',
      'Surging AWS S3 egress fees when teams sync 500MB+ IndexedDB profiles dozens of times per day.',
      'Vendor billing friction from per-seat fees scaling linearly with seasonal contractor headcount.',
    ],
    configSpecs: [
      {
        layer: 'Access Control (RBAC)',
        recommendation: 'OWNER / ADMIN / MEMBER / LAUNCHER Roles',
        reason: 'LAUNCHER staff operate browsers without inspecting proxy secrets or exporting raw cookies.',
      },
      {
        layer: 'Concurrency Control',
        recommendation: 'Atomic Redis Distributed Lease + 20s Heartbeat',
        reason: 'Prevents dual-operator launches by enforcing HTTP 423 Locked until active session close.',
      },
      {
        layer: 'Storage Cryptography',
        recommendation: 'Client-Side AES-256-GCM + Cloudflare R2',
        reason: 'Zero-knowledge archive encryption before upload plus $0.00 egress fees on downloads.',
      },
      {
        layer: 'Support SLA',
        recommendation: '24/7 Priority WhatsApp + Dedicated Onboarding',
        reason: 'Direct engineering escalation when launching custom agency proxy stacks.',
      },
    ],
    codeSnippetTitle: 'Atomic Profile Lock Pattern Inside Fastify Gateway',
    codeSnippetLanguage: 'typescript',
    codeSnippet: `// Enforced server-side before cloud sync download starts:
const lockKey = \`mahi:lock:profile:\${profileId}\`;
const acquired = await redis.set(lockKey, workerInstanceId, 'NX', 'EX', 60);
if (!acquired) {
  return reply.code(423).send({ error: 'Profile locked by active operator session.' });
}`,
    faqs: [
      {
        question: 'Can VA contractors launch client profiles without seeing proxy passwords or cookies?',
        answer:
          'Yes. Assigning the LAUNCHER role lets team members start and browse assigned profiles inside MAHI Desktop while hiding proxy credentials and disabling cookie export.',
      },
      {
        question: 'How much does cloud profile sync cost for large teams?',
        answer:
          'MAHI Browser stores encrypted snapshots over Cloudflare R2 with zero egress fees—Ultimate includes unlimited local profiles, 2 device workspaces, and full E2EE cloud workspace sync for ₹1,499 ($24)/year.',
      },
      {
        question: 'What happens if a teammate closes their laptop suddenly while a profile lock is held?',
        answer:
          'The desktop client renews leases via a 20-second heartbeat and automatically frees stalled locks upon 60-second TTL expiration or explicit Unlock action by an Admin.',
      },
    ],
    relatedDocsPath: '/docs/team-workspaces',
    relatedDocsLabel: 'Read Team & R2 Sync Docs',
  },
};

export const USE_CASE_LIST: UseCasePillar[] = Object.values(USE_CASE_PILLARS);

export const USE_CASE_HUB_FAQS: readonly UseCaseFaq[] = [
  {
    question: 'Does one MAHI Browser installation handle both Chromium and Firefox profiles?',
    answer:
      'Yes. MAHI Browser ships Chromium 138.0.7204.0 built in and downloads/launches hardened Camoufox C++ (Firefox 135 ESR base) on demand per profile inside the same workspace.',
  },
  {
    question: 'Do I lose access to local profiles if my internet drops or cloud servers maintain?',
    answer:
      'No. MAHI operates Local-First with air-gapped SQLite storage (sql.js). Profiles launch locally without requiring round-trips to centralized SaaS VMs.',
  },
  {
    question: 'How fast can I test MAHI Browser across these workflows?',
    answer:
      'Download MAHI Browser v1.7.2 on Windows, macOS, or Linux and create up to 15 full-featured local profiles free forever with zero credit card required.',
  },
];
