import type { TrackerConfig } from '@/lib/types';

export type TtuReaderId = 'ttsu' | 'yatsu' | 'yomiyasu';

/** Page details of one reader of the ttu family. */
export interface TtuReader {
  readonly id: TtuReaderId;
  readonly name: string;
  /** Host that needs no user action; empty for readers that are only self-hosted. */
  readonly hostname: string;
  isEnabled(config: TrackerConfig): boolean;
  isReadingViewActive(doc: Document): boolean;
  /** The book title from the page title. This is the key of the book's history and link. */
  getTitle(rawTitle: string): string;
  /** A title shown before a book has loaded. */
  isPlaceholderTitle(title: string): boolean;
  /** Keys that older versions filed the same book under. */
  legacyTitles?(rawTitle: string): string[];
  onUpdateStyles?(host: HTMLElement): void;
}
