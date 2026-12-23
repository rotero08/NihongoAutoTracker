/**
 * ── Reading Types ────────────────────────────────────────────────────────────
 *
 * Shared contracts of the reader integrations: the reader registry, the
 * controller the in-reader dashboard talks to, and the sources that read a
 * reader's position.
 */

import type { ReadingMediaType } from '../types';

export type ReaderId =
  | 'ttsu'
  | 'yatsu'
  | 'yomiyasu'
  | 'mokuro'
  | 'mokuro-html'
  | 'syosetu'
  | 'kakuyomu'
  | 'aozora'
  | 'satori'
  | 'pixiv';

export interface ReaderDescriptor {
  id: ReaderId;
  name: string;
  /** `ttu` readers run in the text tracker; `generic` ones in the reader tracker. */
  kind: 'ttu' | 'generic';
  mediaType: ReadingMediaType;
  /** Exact hostnames that need no user action. */
  hosts: string[];
  /** Users may add their own hosts. */
  selfHosted?: boolean;
}

export interface ReaderBook {
  key: string;
  rawTitle: string;
  title: string;
  volume: number;
  mediaType: ReadingMediaType;
}

export interface ReaderState {
  running: boolean;
  timeMs: number;
  chars: number;
  pages: number;
  note: null | 'syncing' | 'jump-ignored' | 'idle-paused' | 'skip-stopped';
}

export interface ReaderController {
  readonly readerId: ReaderId;
  readonly readerName: string;
  book(): ReaderBook;
  state(): ReaderState;
  subscribe(fn: () => void): () => void;
  setRunning(on: boolean): void;
  setTimeMs(ms: number): void;
  setChars(n: number): void;
  reset(): Promise<void>;
  save(): Promise<{ ok: boolean; error?: string }>;
  directSend(): Promise<{ ok: boolean; error?: string }>;
}

export interface ReadingSnapshot {
  /** Stable across the episodes or volumes of a work, e.g. `syosetu:n9669bk`. */
  workKey: string;
  workTitle: string;
  /** The episode or volume. */
  unitKey: string;
  unitTitle?: string;
  volume?: number;
  /** Characters before the first thing visible when the unit opened. */
  start: number;
  /** Characters up to the last fully read point. */
  position: number;
  unitLength?: number;
  /** Image readers. */
  page?: number;
  pageStart?: number;
}

export interface ReadingSource {
  read(): ReadingSnapshot | null | Promise<ReadingSnapshot | null>;
  watch?(onChange: () => void): () => void;
  /** Larger forward steps are jumps, not reading. */
  jumpLimit?: { chars?: number; pages?: number };
  dispose?(): void;
}

export interface ReadingSourceModule {
  id: ReaderId;
  create(loc: Location, doc: Document): ReadingSource | null;
}
