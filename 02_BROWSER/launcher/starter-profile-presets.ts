import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const MAHI_BOOKMARK_OWNED_KEY = 'mahi_owned';
export const MAHI_BOOKMARK_ID_KEY = 'mahi_id';

export type ChromiumBookmarkRootKey = 'bookmark_bar' | 'other' | 'synced';

const CHROMIUM_ROOT_DEFS: ReadonlyArray<{ key: ChromiumBookmarkRootKey; name: string; defaultGuid: string; defaultId: string }> = [
  { key: 'bookmark_bar', name: 'Bookmarks bar', defaultGuid: '0bc5d13f-2cba-5d74-951f-3f233fe6c908', defaultId: '1' },
  { key: 'other', name: 'Other bookmarks', defaultGuid: '82b081ec-3dd3-529c-8475-ab6c344590dd', defaultId: '2' },
  { key: 'synced', name: 'Mobile bookmarks', defaultGuid: '4cf2e351-0e85-532b-bb37-df045d8f8d2f', defaultId: '3' },
];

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

export interface ManagedBookmarkInput {
  id?: string;
  title: string;
  url: string;
  root?: ChromiumBookmarkRootKey;
  path?: string[];
}

export interface BookmarkMergeResult {
  merged: boolean;
  managedCount: number;
  preservedUserCount: number;
  reusedCount: number;
}

interface NormalizedManagedBookmark {
  id: string;
  title: string;
  url: string;
  root: ChromiumBookmarkRootKey;
  path: string[];
}

type WantTreeNode =
  | { kind: 'mark'; mark: NormalizedManagedBookmark }
  | { kind: 'folder'; id: string; name: string; children: WantTreeNode[] };

type MergeSlot =
  | { kind: 'ours' }
  | { kind: 'keep'; node: Record<string, unknown> }
  | { kind: 'folder'; index: number };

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

function stableHashId(prefix: string, parts: string[]): string {
  const digest = crypto.createHash('sha1').update(`${prefix}\0${parts.join('\0')}`, 'utf8').digest('hex').slice(0, 12);
  return `${prefix}-${digest}`;
}

function buildNodeMetaInfo(
  existingMeta: unknown,
  mahiId?: string
): Record<string, unknown> {
  const meta =
    existingMeta && typeof existingMeta === 'object' && !Array.isArray(existingMeta)
      ? { ...(existingMeta as Record<string, unknown>) }
      : {};
  meta[MAHI_BOOKMARK_OWNED_KEY] = '1';
  if (mahiId && mahiId.trim().length > 0) {
    meta[MAHI_BOOKMARK_ID_KEY] = mahiId.trim();
  }
  return meta;
}

export function isMahiOwnedBookmarkNode(node: unknown): boolean {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  const meta = (node as Record<string, unknown>).meta_info;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false;
  const owned = (meta as Record<string, unknown>)[MAHI_BOOKMARK_OWNED_KEY];
  return owned === '1' || owned === true;
}

function treeHasMahiOwnedNode(node: unknown): boolean {
  if (isMahiOwnedBookmarkNode(node)) return true;
  if (!node || typeof node !== 'object') return false;
  const rec = node as Record<string, unknown>;
  if (Array.isArray(rec.children)) {
    for (const child of rec.children) {
      if (treeHasMahiOwnedNode(child)) return true;
    }
  }
  if (rec.roots && typeof rec.roots === 'object' && !Array.isArray(rec.roots)) {
    for (const rootVal of Object.values(rec.roots as Record<string, unknown>)) {
      if (treeHasMahiOwnedNode(rootVal)) return true;
    }
  }
  return false;
}

export function hasMahiOwnedBookmarks(bookmarksPath: string): boolean {
  if (!fs.existsSync(bookmarksPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(bookmarksPath, 'utf8'));
    return treeHasMahiOwnedNode(parsed);
  } catch {
    return false;
  }
}

export function flattenStarterBookmarksToManagedInputs(): ManagedBookmarkInput[] {
  const out: ManagedBookmarkInput[] = [];
  for (const entry of STARTER_BOOKMARKS_BAR) {
    if (entry.type === 'folder') {
      for (const child of entry.children) {
        out.push({
          id: stableHashId('starter', [entry.name, child.name, child.url]),
          title: child.name,
          url: child.url,
          root: 'bookmark_bar',
          path: [entry.name],
        });
      }
    } else {
      out.push({
        id: stableHashId('starter', ['bar', entry.name, entry.url]),
        title: entry.name,
        url: entry.url,
        root: 'bookmark_bar',
        path: [],
      });
    }
  }
  return out;
}

export function normalizeCustomBookmarksToManagedInputs(
  bookmarks: Array<{ id?: string; title: string; url: string; root?: ChromiumBookmarkRootKey; path?: string[] }>
): ManagedBookmarkInput[] {
  const out: ManagedBookmarkInput[] = [];
  for (const item of bookmarks) {
    if (!item || typeof item.url !== 'string' || !item.url.trim()) continue;
    const trimmedUrl = item.url.trim();
    const trimmedTitle = (item.title || trimmedUrl).trim();
    const cleanPath = Array.isArray(item.path)
      ? item.path.map((segment) => String(segment).trim()).filter(Boolean)
      : [];
    const root: ChromiumBookmarkRootKey =
      item.root === 'other' || item.root === 'synced' ? item.root : 'bookmark_bar';
    const explicitId = typeof item.id === 'string' && item.id.trim().length > 0 ? item.id.trim() : undefined;
    out.push({
      id: explicitId ?? stableHashId('custom', [root, cleanPath.join('/'), trimmedUrl]),
      title: trimmedTitle,
      url: trimmedUrl,
      root,
      path: cleanPath,
    });
  }
  return out;
}

function emptyBookmarksDocument(nowChromeEpoch: string): Record<string, unknown> {
  const roots: Record<string, unknown> = {};
  for (const def of CHROMIUM_ROOT_DEFS) {
    roots[def.key] = {
      children: [],
      date_added: nowChromeEpoch,
      date_modified: def.key === 'bookmark_bar' ? nowChromeEpoch : '0',
      guid: def.defaultGuid,
      id: def.defaultId,
      name: def.name,
      type: 'folder',
    };
  }
  return {
    checksum: '',
    roots,
    version: 1,
  };
}

function findMaxNumericId(node: unknown, currentMax = 0): number {
  let maxId = currentMax;
  if (!node || typeof node !== 'object') return maxId;
  const rec = node as Record<string, unknown>;
  if (typeof rec.id === 'string') {
    const parsed = Number.parseInt(rec.id, 10);
    if (Number.isFinite(parsed) && parsed > maxId) {
      maxId = parsed;
    }
  }
  if (Array.isArray(rec.children)) {
    for (const child of rec.children) {
      maxId = findMaxNumericId(child, maxId);
    }
  }
  if (rec.roots && typeof rec.roots === 'object' && !Array.isArray(rec.roots)) {
    for (const rootVal of Object.values(rec.roots as Record<string, unknown>)) {
      maxId = findMaxNumericId(rootVal, maxId);
    }
  }
  return maxId;
}

function collectMahiUrlNodes(node: unknown, out: Map<string, Record<string, unknown>>): void {
  if (!node || typeof node !== 'object') return;
  const rec = node as Record<string, unknown>;
  if (rec.type === 'url' && isMahiOwnedBookmarkNode(rec)) {
    const meta = rec.meta_info as Record<string, unknown>;
    const idVal = typeof meta[MAHI_BOOKMARK_ID_KEY] === 'string' ? meta[MAHI_BOOKMARK_ID_KEY].trim() : '';
    if (idVal && !out.has(idVal)) {
      out.set(idVal, { ...rec });
    }
  }
  if (Array.isArray(rec.children)) {
    for (const child of rec.children) {
      collectMahiUrlNodes(child, out);
    }
  }
  if (!Array.isArray(rec.children) && rec.roots && typeof rec.roots === 'object' && !Array.isArray(rec.roots)) {
    for (const rootVal of Object.values(rec.roots as Record<string, unknown>)) {
      collectMahiUrlNodes(rootVal, out);
    }
  }
}

function countUserUrlNodes(node: unknown): number {
  if (!node || typeof node !== 'object') return 0;
  const rec = node as Record<string, unknown>;
  let count = rec.type === 'url' && !isMahiOwnedBookmarkNode(rec) ? 1 : 0;
  if (Array.isArray(rec.children)) {
    for (const child of rec.children) {
      count += countUserUrlNodes(child);
    }
  }
  return count;
}

function buildWantTreeForRoot(marks: NormalizedManagedBookmark[]): WantTreeNode[] {
  const top: WantTreeNode[] = [];
  for (const mark of marks) {
    let cursor = top;
    const prefixSegments: string[] = [mark.root];
    for (const folderName of mark.path) {
      prefixSegments.push(folderName);
      let existing = cursor.find(
        (node): node is Extract<WantTreeNode, { kind: 'folder' }> =>
          node.kind === 'folder' && node.name === folderName
      );
      if (!existing) {
        existing = {
          kind: 'folder',
          id: stableHashId('folder', prefixSegments),
          name: folderName,
          children: [],
        };
        cursor.push(existing);
      }
      cursor = existing.children;
    }
    cursor.push({ kind: 'mark', mark });
  }
  return top;
}

/**
 * Merges MAHI-managed bookmarks into an existing Chromium Bookmarks document non-destructively.
 * Only nodes tagged with `meta_info.mahi_owned === "1"` are created/updated/pruned; user personal
 * bookmarks and folders stay intact without duplication or deletion.
 */
export function mergeManagedBookmarksIntoDocument(
  existingDoc: Record<string, unknown> | null | undefined,
  managedItems: ManagedBookmarkInput[],
  nowChromeEpoch: string
): {
  document: Record<string, unknown>;
  managedCount: number;
  preservedUserCount: number;
  reusedCount: number;
} {
  const normalized = normalizeCustomBookmarksToManagedInputs(managedItems);
  const seenIds = new Set<string>();
  const uniqueMarks: NormalizedManagedBookmark[] = [];
  for (const item of normalized) {
    const id = item.id || stableHashId('custom', [item.root || 'bookmark_bar', (item.path || []).join('/'), item.url]);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    uniqueMarks.push({
      id,
      title: item.title,
      url: item.url,
      root: item.root || 'bookmark_bar',
      path: item.path || [],
    });
  }

  const baseDoc: Record<string, unknown> =
    existingDoc && typeof existingDoc === 'object' && !Array.isArray(existingDoc)
      ? JSON.parse(JSON.stringify(existingDoc))
      : emptyBookmarksDocument(nowChromeEpoch);

  if (!baseDoc.roots || typeof baseDoc.roots !== 'object' || Array.isArray(baseDoc.roots)) {
    baseDoc.roots = emptyBookmarksDocument(nowChromeEpoch).roots;
  }

  const roots = baseDoc.roots as Record<string, Record<string, unknown>>;
  let nextId = Math.max(9, findMaxNumericId(baseDoc));
  const reuseById = new Map<string, Record<string, unknown>>();
  collectMahiUrlNodes(baseDoc, reuseById);

  let reusedCount = 0;

  const allocId = (): string => {
    nextId += 1;
    return String(nextId);
  };

  const buildUrlNode = (mark: NormalizedManagedBookmark): Record<string, unknown> => {
    const reused = reuseById.get(mark.id);
    if (reused) {
      reuseById.delete(mark.id);
      reusedCount += 1;
      return {
        ...reused,
        name: mark.title,
        type: 'url',
        url: mark.url,
        meta_info: buildNodeMetaInfo(reused.meta_info, mark.id),
      };
    }
    const idNum = nextId + 1;
    return {
      date_added: nowChromeEpoch,
      date_last_used: '0',
      guid: nextChromeGuid(idNum),
      id: allocId(),
      meta_info: buildNodeMetaInfo(undefined, mark.id),
      name: mark.title,
      type: 'url',
      url: mark.url,
    };
  };

  const buildFolderNode = (name: string, folderId: string): Record<string, unknown> => {
    const idNum = nextId + 1;
    return {
      children: [],
      date_added: nowChromeEpoch,
      date_last_used: '0',
      date_modified: nowChromeEpoch,
      guid: nextChromeGuid(idNum),
      id: allocId(),
      meta_info: buildNodeMetaInfo(undefined, folderId),
      name,
      type: 'folder',
    };
  };

  const mergeChildren = (
    existingChildren: Array<Record<string, unknown>>,
    wantNodes: WantTreeNode[]
  ): Array<Record<string, unknown>> => {
    const seq: MergeSlot[] = [];
    const mahiFolders: Array<{ name: string; node: Record<string, unknown> } | null> = [];

    for (const rawNode of existingChildren) {
      if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) continue;
      if (isMahiOwnedBookmarkNode(rawNode)) {
        if (rawNode.type === 'folder') {
          mahiFolders.push({
            name: String(rawNode.name || ''),
            node: rawNode,
          });
          seq.push({ kind: 'folder', index: mahiFolders.length - 1 });
        } else {
          seq.push({ kind: 'ours' });
        }
      } else {
        // User node (bookmark or personal folder): keep in place, only prune any obsolete MAHI link inside it
        if (rawNode.type === 'folder' && Array.isArray(rawNode.children)) {
          rawNode.children = mergeChildren(rawNode.children as Array<Record<string, unknown>>, []);
        }
        seq.push({ kind: 'keep', node: rawNode });
      }
    }

    const desiredNodes: Array<Record<string, unknown>> = [];
    for (const want of wantNodes) {
      if (want.kind === 'mark') {
        desiredNodes.push(buildUrlNode(want.mark));
      } else {
        const matchIdx = mahiFolders.findIndex((f) => f && f.name === want.name);
        let folderNode: Record<string, unknown>;
        if (matchIdx >= 0 && mahiFolders[matchIdx]) {
          folderNode = mahiFolders[matchIdx].node;
          mahiFolders[matchIdx] = null;
        } else {
          folderNode = buildFolderNode(want.name, want.id);
        }
        const prevKids = Array.isArray(folderNode.children)
          ? (folderNode.children as Array<Record<string, unknown>>)
          : [];
        folderNode.children = mergeChildren(prevKids, want.children);
        folderNode.meta_info = buildNodeMetaInfo(folderNode.meta_info, want.id);
        desiredNodes.push(folderNode);
      }
    }

    // Any MAHI folder no longer wanted still survives (without MAHI ownership) if a user added personal links inside it
    const resolvedSeq: MergeSlot[] = seq.map((slot) => {
      if (slot.kind !== 'folder') return slot;
      const leftover = mahiFolders[slot.index];
      if (!leftover) return { kind: 'ours' };
      const prevKids = Array.isArray(leftover.node.children)
        ? (leftover.node.children as Array<Record<string, unknown>>)
        : [];
      const keptKids = mergeChildren(prevKids, []);
      if (keptKids.length === 0) {
        return { kind: 'ours' };
      }
      const nextMeta =
        leftover.node.meta_info && typeof leftover.node.meta_info === 'object'
          ? { ...(leftover.node.meta_info as Record<string, unknown>) }
          : undefined;
      if (nextMeta) {
        delete nextMeta[MAHI_BOOKMARK_OWNED_KEY];
        delete nextMeta[MAHI_BOOKMARK_ID_KEY];
        if (Object.keys(nextMeta).length === 0) {
          delete leftover.node.meta_info;
        } else {
          leftover.node.meta_info = nextMeta;
        }
      }
      leftover.node.children = keptKids;
      return { kind: 'keep', node: leftover.node };
    });

    const ourSlotCount = resolvedSeq.filter((s) => s.kind === 'ours').length;
    const output: Array<Record<string, unknown>> = [];
    let cursor = 0;

    if (ourSlotCount === 0) {
      output.push(...desiredNodes);
      cursor = desiredNodes.length;
    }

    let seenSlots = 0;
    for (const slot of resolvedSeq) {
      if (slot.kind === 'keep') {
        output.push(slot.node);
      } else if (slot.kind === 'ours') {
        seenSlots += 1;
        if (seenSlots < ourSlotCount) {
          if (cursor < desiredNodes.length) {
            output.push(desiredNodes[cursor++]);
          }
        } else {
          while (cursor < desiredNodes.length) {
            output.push(desiredNodes[cursor++]);
          }
        }
      }
    }

    return output;
  };

  for (const def of CHROMIUM_ROOT_DEFS) {
    if (!roots[def.key] || typeof roots[def.key] !== 'object') {
      roots[def.key] = {
        children: [],
        date_added: nowChromeEpoch,
        date_modified: nowChromeEpoch,
        guid: def.defaultGuid,
        id: allocId(),
        name: def.name,
        type: 'folder',
      };
    }
    const rootNode = roots[def.key];
    const prevChildren = Array.isArray(rootNode.children)
      ? (rootNode.children as Array<Record<string, unknown>>)
      : [];
    const rootWant = buildWantTreeForRoot(uniqueMarks.filter((m) => m.root === def.key));
    rootNode.children = mergeChildren(prevChildren, rootWant);
  }

  baseDoc.checksum = '';
  delete baseDoc.checksum_sha256;
  if (typeof baseDoc.version !== 'number') {
    baseDoc.version = 1;
  }

  let preservedUserCount = 0;
  for (const def of CHROMIUM_ROOT_DEFS) {
    preservedUserCount += countUserUrlNodes(roots[def.key]);
  }

  return {
    document: baseDoc,
    managedCount: uniqueMarks.length,
    preservedUserCount,
    reusedCount,
  };
}

/**
 * Safely reads, non-destructively merges, and atomically writes `Default/Bookmarks`.
 * Never overwrites corrupt/non-object JSON bookmarks files.
 */
export function mergeManagedBookmarksFile(
  bookmarksPath: string,
  managedItems: ManagedBookmarkInput[],
  nowChromeEpoch: string
): BookmarkMergeResult {
  let existingDoc: Record<string, unknown> | null = null;
  if (fs.existsSync(bookmarksPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(bookmarksPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.roots || typeof parsed.roots !== 'object') {
        return { merged: false, managedCount: 0, preservedUserCount: 0, reusedCount: 0 };
      }
      existingDoc = parsed as Record<string, unknown>;
    } catch {
      return { merged: false, managedCount: 0, preservedUserCount: 0, reusedCount: 0 };
    }
  }

  const merged = mergeManagedBookmarksIntoDocument(existingDoc, managedItems, nowChromeEpoch);
  const dir = path.dirname(bookmarksPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${bookmarksPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(merged.document, null, 2), 'utf8');
    fs.renameSync(tmpPath, bookmarksPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }

  return {
    merged: true,
    managedCount: merged.managedCount,
    preservedUserCount: merged.preservedUserCount,
    reusedCount: merged.reusedCount,
  };
}

export function buildStarterBookmarksDocument(nowChromeEpoch: string): Record<string, unknown> {
  return mergeManagedBookmarksIntoDocument(null, flattenStarterBookmarksToManagedInputs(), nowChromeEpoch).document;
}

export function buildCustomBookmarksDocument(
  bookmarks: Array<{ title: string; url: string }>,
  nowChromeEpoch: string
): Record<string, unknown> {
  return mergeManagedBookmarksIntoDocument(
    null,
    normalizeCustomBookmarksToManagedInputs(bookmarks),
    nowChromeEpoch
  ).document;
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
