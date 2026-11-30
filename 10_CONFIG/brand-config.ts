/**
 * MAHI Browser - Authoritative Central Brand Configuration
 * Strict centralized brand asset system locking the 4 approved final logo assets.
 */

import { getSiteConfig } from './shared/site-config.js';
import { APP_VERSION } from './shared/version.js';
import {
  APP_AUTHOR,
  DEFAULT_UPI_QR_ASSET,
  GRIEVANCE_OFFICER_NAME,
  GRIEVANCE_RESPONSE_DAYS,
  LEGAL_BRAND_NAME,
  LEGAL_COUNTRY,
  LEGAL_GSTIN,
  LEGAL_REGISTERED_ADDRESS,
  LEGAL_SELLER_NAME,
  LEGAL_STATE,
  REFUND_WINDOW_DAYS,
  getRuntimePaymentMetadata,
} from './contact-config.js';

// Authoritative Master Asset Identifiers & Paths
export const PRIMARY_LOGO = '/brand/mahi-browser-logo-primary.png'; // ASSET A (Full Logo with wordmark)
export const RED_MARK = '/brand/mahi-browser-mark-red.png';         // ASSET B (Red Dragon Mark)
export const DARK_MARK = '/brand/mahi-browser-mark-dark.png';       // ASSET C (Black + Red Dragon Mark)
export const APP_ICON = '/brand/mahi-browser-app-icon.png';         // ASSET D (Red Squircle White Dragon App Icon)

export const BRAND_CONFIG = {
  productName: LEGAL_BRAND_NAME,
  brandName: LEGAL_BRAND_NAME,
  shortName: 'MAHI',
  version: APP_VERSION,
  tagline: 'Enterprise Anti-Detect & Multi-Session Automation Hub',
  creator: APP_AUTHOR,
  creatorBranding: `By ${APP_AUTHOR}`,
  company: APP_AUTHOR,
  legalName: `${LEGAL_BRAND_NAME} — By ${LEGAL_SELLER_NAME}`,
  get supportEmail(): string {
    return getRuntimePaymentMetadata().supportEmail;
  },
  get officialEmail(): string {
    return getRuntimePaymentMetadata().supportEmail;
  },
  get businessEmail(): string {
    return getRuntimePaymentMetadata().businessEmail;
  },
  get hubEmail(): string {
    return getRuntimePaymentMetadata().businessEmail;
  },
  get whatsapp() {
    const meta = getRuntimePaymentMetadata();
    return {
      rawNumber: meta.whatsappRawNumber,
      number: meta.whatsappNumber,
      display: meta.whatsappDisplay,
      url: meta.whatsappUrl,
    };
  },
  get website(): string {
    return getSiteConfig({ productionFallback: true }).websiteUrl;
  },
  get consoleUrl(): string {
    return getSiteConfig({ productionFallback: true }).appUrl;
  },
  legal: {
    get sellerName(): string {
      return getRuntimePaymentMetadata().legalSellerName;
    },
    brandName: LEGAL_BRAND_NAME,
    country: LEGAL_COUNTRY,
    state: LEGAL_STATE,
    gstin: LEGAL_GSTIN,
    registeredAddress: LEGAL_REGISTERED_ADDRESS,
    grievanceOfficer: GRIEVANCE_OFFICER_NAME,
    get grievanceOfficerEmail(): string {
      return getRuntimePaymentMetadata().grievanceOfficerEmail;
    },
    grievanceResponseDays: GRIEVANCE_RESPONSE_DAYS,
    refundWindowDays: REFUND_WINDOW_DAYS,
  },

  // Authoritative Approved Assets
  assets: {
    // 4 Master Roles
    primaryLogo: PRIMARY_LOGO,
    redMark: RED_MARK,
    darkMark: DARK_MARK,
    appIcon: APP_ICON,

    // Aliases and backward-compatible paths
    master: '13_ASSETS/brand/mahi-browser-logo-master.png',
    logoHorizontal: PRIMARY_LOGO,
    logoDark: DARK_MARK,
    mark: RED_MARK,
    markLight: RED_MARK,
    markDark: DARK_MARK,
    markMono: RED_MARK,
    icon: APP_ICON,
    ico: '/favicon.ico',
    favicon: '/favicon.ico',
    upiQr: DEFAULT_UPI_QR_ASSET,
  },

  // Authoritative SHA-256 Hashes
  hashes: {
    ASSET_A: '2ce7854ac00975cc7e57881345bf1cc3b9e14940b0b1e59270e18aec2235efe8',
    ASSET_B: '916b50d58aec8398058645e968318778efed9879082ae62f908e51130e1f04a5',
    ASSET_C: 'a8a871b9e597a088699e6b38a49c25a6e454c3ab09aca74f031741d32de0a883',
    ASSET_D: 'f5dcca2de1050e4e381bbb49b305b0b406773f888c54f08cde00eb97319f4f4d',
    ASSET_UPI_QR: '14e4328115848ca0b89eb22c757a13306a2cae796c27a60834034c00d68f07b1',
  },

  // Brand Palette
  colors: {
    primaryCrimson: '#B91C1C',
    deepRuby: '#991B1B',
    accentRed: '#DC2626',
    dragonGlow: '#EF4444',
    darkSurface: '#0B0F19',
    darkCard: '#0F172A',
  },
} as const;

export default BRAND_CONFIG;

