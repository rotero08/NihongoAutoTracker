import { beforeEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';

beforeEach(() => {
  fakeBrowser.reset();
  // The queue code traces every transaction in development builds.
  vi.spyOn(console, 'log').mockImplementation(() => {});
  // No test talks to a real server: tests that need replies mock them.
  vi.stubGlobal('fetch', () => Promise.reject(new Error('Network is disabled in tests')));
});
