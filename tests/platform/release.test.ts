/** Guards for what the release tooling reads from the project files. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (name: string) => readFileSync(resolve(process.cwd(), name), 'utf8');

// The pattern of `.github/scripts/release.js` and of the deploy workflow's version check.
const VERSION = /\bversion:\s*['"`]([^'"`]+)['"`]/;

describe('release tooling', () => {
  it('finds the manifest version, equal to the package version', () => {
    const version = read('wxt.config.ts').match(VERSION)?.[1];
    expect(version).toBe(JSON.parse(read('package.json')).version);
  });

  it('keeps the store description short enough not to be cut', () => {
    // `.github/scripts/sync-description.js` truncates anything longer.
    expect(read('STORE_DESCRIPTION.md').length).toBeLessThanOrEqual(3000);
  });
});
