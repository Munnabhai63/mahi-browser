import fs from 'node:fs';

export interface BookmarkFolderSpec {
  type: 'folder';
  name: string;
  children: Array<{ type: 'url'; name: string; url: string }>;
}

export interface BookmarkLinkSpec {
  type: 'url';
  name: string;
  url: string;
}

export type StarterBookmarkEntry = BookmarkFolderSpec | BookmarkLinkSpec;

export interface NtpCustomLinkSpec {
  isMostVisited: boolean;
  title: string;
  url: string;
}

export const STARTER_BOOKMARKS_BAR: readonly StarterBookmarkEntry[] = [
  {
    type: 'folder',
    name: 'Facebook',
    children: [
      { type: 'url', name: 'Facebook', url: 'https://www.facebook.com/' },
      { type: 'url', name: 'Notifications', url: 'https://www.facebook.com/settings?tab=notifications' },
      { type: 'url', name: 'Account Quality', url: 'https://www.facebook.com/accountquality' },
      { type: 'url', name: 'Ads Manager', url: 'https://www.facebook.com/adsmanager/manage/campaigns' },
      { type: 'url', name: 'Billing', url: 'https://www.facebook.com/ads/manager/account_settings/account_billing' },
      { type: 'url', name: 'Business Manager', url: 'https://business.facebook.com/select' },
    ],
  },
  {
    type: 'folder',
    name: 'Dropshipping',
    children: [
      { type: 'url', name: 'Amazon', url: 'https://www.amazon.com/' },
      { type: 'url', name: 'eBay', url: 'https://www.ebay.com/' },
      { type: 'url', name: 'Shopify', url: 'https://www.shopify.com/' },
      { type: 'url', name: 'Walmart', url: 'https://www.walmart.com/' },
      { type: 'url', name: 'Aliexpress', url: 'https://www.aliexpress.com/' },
      { type: 'url', name: 'PayPal', url: 'https://www.paypal.com/' },
      { type: 'url', name: 'Payoneer', url: 'https://www.payoneer.com/' },
    ],
  },
  {
    type: 'folder',
    name: 'Crypto',
    children: [
      { type: 'url', name: 'Coinlist', url: 'https://coinlist.co/' },
      { type: 'url', name: 'Binance', url: 'https://www.binance.com/' },
      { type: 'url', name: 'Discord', url: 'https://discord.com/' },
    ],
  },
  { type: 'url', name: 'Facebook', url: 'https://www.facebook.com/' },
  { type: 'url', name: 'Amazon', url: 'https://www.amazon.com/' },
  { type: 'url', name: 'TikTok', url: 'https://www.tiktok.com/' },
  { type: 'url', name: 'Google Ads', url: 'https://ads.google.com/' },
  { type: 'url', name: 'Browser check', url: 'https://pixelscan.net/' },
];

export const STARTER_NTP_CUSTOM_LINKS: readonly NtpCustomLinkSpec[] = [
  { isMostVisited: false, title: 'Facebook', url: 'https://www.facebook.com/' },
  { isMostVisited: false, title: 'Google Ads', url: 'https://ads.google.com/' },
  { isMostVisited: false, title: 'TikTok', url: 'https://www.tiktok.com/' },
  { isMostVisited: false, title: 'Amazon', url: 'https://www.amazon.com/' },
  { isMostVisited: false, title: 'eBay', url: 'https://www.ebay.com/' },
  { isMostVisited: false, title: 'YouTube', url: 'https://www.youtube.com/' },
  { isMostVisited: false, title: 'Coinlist', url: 'https://coinlist.co/' },
  { isMostVisited: false, title: 'Huobi', url: 'https://www.huobi.com/' },
  { isMostVisited: false, title: 'bet365', url: 'https://www.bet365.com/' },
  { isMostVisited: false, title: 'PayPal', url: 'https://www.paypal.com/' },
];

function nextChromeGuid(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

export function buildStarterBookmarksDocument(nowChromeEpoch: string): Record<string, unknown> {
  let nextId = 10;
  const serializeEntry = (entry: StarterBookmarkEntry): Record<string, unknown> => {
    const idNum = nextId++;
    if (entry.type === 'folder') {
      return {
        children: entry.children.map((child) => serializeEntry(child)),
        date_added: nowChromeEpoch,
        date_modified: nowChromeEpoch,
        guid: nextChromeGuid(idNum),
        id: String(idNum),
        name: entry.name,
        type: 'folder',
      };
    }
    return {
      date_added: nowChromeEpoch,
      guid: nextChromeGuid(idNum),
      id: String(idNum),
      name: entry.name,
      type: 'url',
      url: entry.url,
    };
  };

  return {
    checksum: '',
    roots: {
      bookmark_bar: {
        children: STARTER_BOOKMARKS_BAR.map((entry) => serializeEntry(entry)),
        date_added: nowChromeEpoch,
        date_modified: nowChromeEpoch,
        guid: '0bc5d13f-2cba-5d74-951f-3f233fe6c908',
        id: '1',
        name: 'Bookmarks bar',
        type: 'folder',
      },
      other: {
        children: [],
        date_added: nowChromeEpoch,
        date_modified: '0',
        guid: '82b081ec-3dd3-529c-8475-ab6c344590dd',
        id: '2',
        name: 'Other bookmarks',
        type: 'folder',
      },
      synced: {
        children: [],
        date_added: nowChromeEpoch,
        date_modified: '0',
        guid: '4cf2e351-0e85-532b-bb37-df045d8f8d2f',
        id: '3',
        name: 'Mobile bookmarks',
        type: 'folder',
      },
    },
    version: 1,
  };
}

export function buildCustomBookmarksDocument(
  bookmarks: Array<{ title: string; url: string }>,
  nowChromeEpoch: string
): Record<string, unknown> {
  const validBookmarks = bookmarks
    .filter((b) => b && typeof b.url === 'string' && b.url.trim().length > 0)
    .map((b, idx) => ({
      date_added: nowChromeEpoch,
      guid: nextChromeGuid(idx + 1),
      id: String(idx + 10),
      name: (b.title || b.url).trim(),
      type: 'url',
      url: b.url.trim(),
    }));

  return {
    checksum: '',
    roots: {
      bookmark_bar: {
        children: validBookmarks,
        date_added: nowChromeEpoch,
        date_modified: nowChromeEpoch,
        guid: '0bc5d13f-2cba-5d74-951f-3f233fe6c908',
        id: '1',
        name: 'Bookmarks bar',
        type: 'folder',
      },
      other: {
        children: [],
        date_added: nowChromeEpoch,
        date_modified: '0',
        guid: '82b081ec-3dd3-529c-8475-ab6c344590dd',
        id: '2',
        name: 'Other bookmarks',
        type: 'folder',
      },
      synced: {
        children: [],
        date_added: nowChromeEpoch,
        date_modified: '0',
        guid: '4cf2e351-0e85-532b-bb37-df045d8f8d2f',
        id: '3',
        name: 'Mobile bookmarks',
        type: 'folder',
      },
    },
    version: 1,
  };
}

/**
 * Returns true if an existing Default/Bookmarks file already contains non-empty bookmarks
 * so user customizations inside Chromium are never overwritten on subsequent launches.
 */
export function hasExistingBookmarksFileWithEntries(bookmarksPath: string): boolean {
  if (!fs.existsSync(bookmarksPath)) {
    return false;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(bookmarksPath, 'utf8')) as {
      roots?: {
        bookmark_bar?: { children?: unknown[] };
        other?: { children?: unknown[] };
        synced?: { children?: unknown[] };
      };
    };
    const barCount = Array.isArray(parsed?.roots?.bookmark_bar?.children)
      ? parsed.roots.bookmark_bar.children.length
      : 0;
    const otherCount = Array.isArray(parsed?.roots?.other?.children) ? parsed.roots.other.children.length : 0;
    const syncedCount = Array.isArray(parsed?.roots?.synced?.children) ? parsed.roots.synced.children.length : 0;
    return barCount + otherCount + syncedCount > 0;
  } catch {
    return false;
  }
}
