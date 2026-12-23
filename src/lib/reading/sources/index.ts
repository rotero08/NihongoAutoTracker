/**
 * ── Reading Sources ──────────────────────────────────────────────────────────
 *
 * Every module in this folder default-exports the `ReadingSourceModule` of one
 * reader. A source is made for each address of a page, and `read()` describes
 * the page as it is when called.
 */

import type { ReaderId, ReadingSource, ReadingSourceModule } from '../types';

const modules = import.meta.glob<ReadingSourceModule>(['./*.ts', '!./index.ts'], { eager: true, import: 'default' });

export function createSource(id: ReaderId, loc: Location, doc: Document): ReadingSource | null {
  const module = Object.values(modules).find((m) => m?.id === id);
  return module?.create(loc, doc) ?? null;
}
