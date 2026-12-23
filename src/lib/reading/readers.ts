/**
 * ── Reader Registry ──────────────────────────────────────────────────────────
 *
 * Which readers exist and where they run. Hosts are compared exactly. Titles
 * and page shapes never turn a reader on for an unknown web host: they only
 * let the popup suggest adding it.
 */

import type { TrackerConfig } from '../types';
import type { ReaderDescriptor, ReaderId } from './types';

export const READERS: readonly ReaderDescriptor[] = [
  { id: 'ttsu', name: 'TTU Reader', kind: 'ttu', mediaType: 'light-novel', hosts: ['reader.ttsu.app'], selfHosted: true },
  { id: 'yatsu', name: 'Yatsu Reader', kind: 'ttu', mediaType: 'light-novel', hosts: ['app.yatsu.moe'] },
  { id: 'yomiyasu', name: 'YomiYasu Reader', kind: 'ttu', mediaType: 'light-novel', hosts: [], selfHosted: true },
  { id: 'mokuro', name: 'Mokuro Reader', kind: 'generic', mediaType: 'manga', hosts: ['reader.mokuro.app'], selfHosted: true },
  { id: 'mokuro-html', name: 'Mokuro (HTML files)', kind: 'generic', mediaType: 'manga', hosts: [], selfHosted: true },
  { id: 'syosetu', name: 'Syosetu', kind: 'generic', mediaType: 'reading', hosts: ['ncode.syosetu.com', 'novel18.syosetu.com'] },
  { id: 'kakuyomu', name: 'Kakuyomu', kind: 'generic', mediaType: 'reading', hosts: ['kakuyomu.jp'] },
  { id: 'aozora', name: 'Aozora Bunko', kind: 'generic', mediaType: 'reading', hosts: ['www.aozora.gr.jp'] },
  { id: 'satori', name: 'Satori Reader', kind: 'generic', mediaType: 'reading', hosts: ['www.satorireader.com'] },
  { id: 'pixiv', name: 'Pixiv Novels', kind: 'generic', mediaType: 'reading', hosts: ['www.pixiv.net'] },
];

export type ReaderLocation = Pick<Location, 'protocol' | 'hostname' | 'host' | 'pathname' | 'search' | 'hash'>;

export const findDescriptor = (id: ReaderId): ReaderDescriptor | undefined => READERS.find((r) => r.id === id);

const userRule = (host: string, cfg: TrackerConfig) => (cfg.readerSites ?? []).find((s) => s.host === host);

const builtinFor = (hostname: string) => READERS.find((r) => r.hosts.includes(hostname));

/** Pages a path-specific reader reads. */
const PATHS: Partial<Record<ReaderId, RegExp>> = {
  syosetu: /^\/n\d+[a-z]+(?:\/\d+)?\/?$/i,
  kakuyomu: /^\/works\/\d+\/episodes\/\d+\/?$/,
  aozora: /^\/cards\/[^/]+\/files\/[^/]+\.html$/,
  satori: /^\/articles\//,
  pixiv: /^\/novel\/show\.php$/,
};

const hasMokuroPages = (doc: Document) => !!doc.getElementById('pagesContainer') && !!doc.getElementById('pageIdxDisplay');

/** YomiYasu opens books in a same-origin frame under /ebook/b of its own page. */
function yomiyasuFrame(loc: ReaderLocation, doc: Document, isTop: boolean): boolean {
  if (isTop || !loc.pathname.startsWith('/ebook/b')) return false;
  try {
    return !!doc.defaultView?.top?.location.href.includes('yomiyasuId');
  } catch {
    return false;
  }
}

/** The reader running in this frame, if any. */
export function findReader(loc: ReaderLocation, doc: Document, cfg: TrackerConfig, isTop: boolean): ReaderDescriptor | null {
  const user = userRule(loc.host, cfg);
  // Mokuro's HTML volumes: local files, or a frame on a reader host of the user (YomiYasu's manga).
  if ((loc.protocol === 'file:' || user) && hasMokuroPages(doc)) return findDescriptor('mokuro-html')!;

  if (user) {
    if (user.readerId === 'yomiyasu') return yomiyasuFrame(loc, doc, isTop) ? findDescriptor('yomiyasu')! : null;
    if (user.readerId === 'mokuro-html') return null;
    return findDescriptor(user.readerId) ?? null;
  }

  const reader = builtinFor(loc.hostname);
  if (!reader) return null;
  // Syosetu pages without a chapter body are indexes and reviews.
  if (reader.id === 'syosetu') return doc.querySelector('.p-novel__body') ? reader : null;
  const path = PATHS[reader.id];
  return path && !path.test(loc.pathname) ? null : reader;
}

/** The reader a URL belongs to, judged by the address alone. */
export function findReaderByUrl(url: string, cfg: TrackerConfig): ReaderDescriptor | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const user = userRule(parsed.host, cfg);
  if (user) return findDescriptor(user.readerId) ?? null;
  const reader = builtinFor(parsed.hostname);
  if (!reader) return null;
  const path = PATHS[reader.id];
  return path && !path.test(parsed.pathname) ? null : reader;
}

/** A reader this unknown page looks like, for "Enable reader tracking here". */
export function suggestReader(url: string, title: string, cfg: TrackerConfig): ReaderDescriptor | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(parsed.protocol) || userRule(parsed.host, cfg) || builtinFor(parsed.hostname)) return null;
  const name = (title || '').trim();
  if (name.endsWith('ッツ Ebook Reader')) return findDescriptor('ttsu')!;
  if (parsed.searchParams.has('yomiyasuId') || name.endsWith('· YomiYasu')) return findDescriptor('yomiyasu')!;
  if (/^#\/reader\/[^/]+\/[^/]+/.test(parsed.hash)) return findDescriptor('mokuro')!;
  if (/\|\s*mokuro$/i.test(name)) return findDescriptor('mokuro-html')!;
  return null;
}

/** Whether the user has this reader switched on. */
export function readerEnabled(reader: ReaderDescriptor, cfg: TrackerConfig): boolean {
  if (reader.id === 'ttsu') return cfg.ttuEnabled !== false;
  if (reader.id === 'yatsu') return cfg.yatsuEnabled !== false;
  if (reader.id === 'yomiyasu') return cfg.yomiyasuEnabled !== false;
  return cfg.readersEnabled?.[reader.id] !== false;
}
