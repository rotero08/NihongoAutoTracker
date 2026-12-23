/**
 * ── Popup Entry Point ────────────────────────────────────────────────────────
 *
 * Bootstraps the Svelte popup application. In dev mode with VITE_MOCK_DATA=true,
 * injects mock queue data so the popup has content to display without needing
 * real browsing sessions.
 */

import { configStorage } from '@/lib/storage/config';
import { readingQueueStorage, stremioQueueStorage, videoQueueStorage } from '@/lib/storage/queues';
import '@/styles/app.css';
import { mount } from 'svelte';
import App from './App.svelte';

/* ── Dev-mode mock data injection ─────────────────────────────────────────── */
/* Only reached under `import.meta.env.DEV`, so none of it is in a release build.
   Each variable is named on its own: reading `import.meta.env` as a whole would
   embed every VITE_ value of `.env` in the bundle. */
async function injectMockData() {
  if (import.meta.env.VITE_MOCK_DATA === 'true') {
    // Read both queues in parallel to save storage IPC round-trip latency
    const [existingVideo, existingReading, existingStremio] = await Promise.all([
      videoQueueStorage.getValue(),
      readingQueueStorage.getValue(),
      stremioQueueStorage.getValue()
    ]);

    /* Only inject if queues are empty (don't overwrite real data) */
    if (existingVideo.length === 0 && existingReading.length === 0 && existingStremio.length === 0) {
      const { MOCK_VIDEO_QUEUE, MOCK_READING_QUEUE, MOCK_STREMIO_QUEUE } = await import('@/dev/mock-data');

      // Perform mock data writes in parallel
      await Promise.all([
        videoQueueStorage.setValue(MOCK_VIDEO_QUEUE as any),
        readingQueueStorage.setValue(MOCK_READING_QUEUE as any),
        stremioQueueStorage.setValue(MOCK_STREMIO_QUEUE as any)
      ]);
    }
  }

  /* Pre-populate API key from env if not set */
  if (import.meta.env.VITE_NT_API_KEY) {
    const cfg = await configStorage.getValue();
    if (!cfg?.apiKey) {
      await configStorage.setValue({ ...cfg, apiKey: import.meta.env.VITE_NT_API_KEY });
    }
  }
}

/* ── Mount ────────────────────────────────────────────────────────────────── */
// Mount the application instantly to paint the primary layout skeleton on the first frame
mount(App, { target: document.getElementById('app')! });

// Run development mock data injection asynchronously so it doesn't block the critical mounting path
if (import.meta.env.DEV) {
  injectMockData().catch((err) => {
    console.warn('[NAT DEV] Mock data injection failed', err);
  });
}
