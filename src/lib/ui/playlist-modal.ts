/**
 * ── Playlist Modal Interface Renderer ───────────────────────────────────────
 * Handles programmatically mounting the Svelte 5 PlaylistModal component.
 */

import {
  bulkSummary,
  classifyRows,
  loadPlaylist,
  logPlaylistVideos,
  watchUrlOf,
  type PlaylistRow,
} from '@/lib/adapters/video/youtube-playlist';
import { configStorage } from '@/lib/storage/config';
import { videoQueueStorage } from '@/lib/storage/queues';
import type { TrackerConfig } from '@/lib/types';
import { setSafeHTML } from '@/lib/utils/dom';
import { showToast } from '@/lib/utils/toast';
import { fetchYouTubeVideoData } from '@/lib/utils/youtube-extraction';
import { mount, unmount } from 'svelte';
import { applyThemeToDocument, getTheme, resolveThemeColors } from './themes';
import { injectModalStyles } from './video-modal';

/** Closes the open modal. */
let dispose: (() => void) | null = null;
/** A bulk log is running: its window stays until it is done. */
let busy = false;
let stopRequested = false;

/** `keepBusy` leaves a running bulk log open (navigation, clicks elsewhere). */
export function cleanupPlaylistModal(options: { keepBusy?: boolean } = {}) {
  if (busy && options.keepBusy) return;
  stopRequested = true;
  dispose?.();
  dispose = null;
  document.querySelectorAll('#nt-playlist-modal').forEach((el) => el.remove());
}

/** Below (or above) the button, kept inside the window. */
function place(container: HTMLElement, btn: HTMLElement, isInline: boolean) {
  const popRect = container.getBoundingClientRect();
  const btnRect = btn.getBoundingClientRect();
  const gap = 6;
  const margin = 12;

  let top = btnRect.bottom + gap;
  const fitsBelow = (top + popRect.height) <= window.innerHeight - margin;
  const fitsAbove = (btnRect.top - popRect.height - gap) >= margin;
  if (!fitsBelow && (fitsAbove || (btnRect.top > window.innerHeight - btnRect.bottom))) {
    top = btnRect.top - popRect.height - gap;
  }

  let left = isInline ? btnRect.right - popRect.width : btnRect.left;
  if (!isInline && btnRect.left + popRect.width > window.innerWidth - margin) {
    left = btnRect.right - popRect.width >= margin
      ? btnRect.right - popRect.width
      : btnRect.left + (btnRect.width / 2) - (popRect.width / 2);
  }
  left = Math.max(margin, Math.min(left, window.innerWidth - popRect.width - margin));
  top = Math.max(margin, Math.min(top, window.innerHeight - popRect.height - margin));

  container.style.top = `${top}px`;
  container.style.left = `${left}px`;
}

export async function showPlaylistSelectorModal(btn: HTMLElement, isInline: boolean, themeName: string) {
  // A second click closes it.
  if (document.getElementById('nt-playlist-modal')) {
    cleanupPlaylistModal({ keepBusy: true });
    return;
  }
  injectModalStyles(getTheme(themeName));

  const container = document.createElement('div');
  container.id = 'nt-playlist-modal';
  // Removed "nt-modal" from the wrapper element to completely eliminate the double nesting box shadow
  container.className = 'nt-playlist-modal-wrapper';
  container.style.position = 'fixed';
  container.style.zIndex = '2147483647';
  setSafeHTML(container, '<div class="nt-modal" style="font-size:12px;">Loading playlist...</div>');
  document.body.appendChild(container);
  place(container, btn, isInline);

  let instance: Record<string, any> | null = null;
  let closed = false;
  const onOutsideClick = (e: MouseEvent) => {
    const path = e.composedPath();
    if (!path.includes(container) && !path.includes(btn)) cleanupPlaylistModal({ keepBusy: true });
  };
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('click', onOutsideClick);
    if (instance) {
      try {
        unmount(instance);
      } catch {
        /* Already unmounted; the node is removed either way. */
      }
    }
    container.remove();
  };
  dispose = close;
  setTimeout(() => {
    if (!closed) document.addEventListener('click', onOutsideClick);
  }, 10);

  try {
    const config = ((await configStorage.getValue()) ?? {}) as TrackerConfig;
    const theme = config.theme ?? 'dark-amber';
    applyThemeToDocument(theme, config.font ?? 'sans', resolveThemeColors(theme, config.customThemes), {
      useStaticInPageLogo: config.useStaticInPageLogo === true,
    });

    const playlist = await loadPlaylist(window.location.href, document, btn, isInline);
    const queued = new Set(((await videoQueueStorage.getValue()) ?? []).map((q) => q.contentTitleEnglish));
    if (closed) return;
    if (!playlist) {
      cleanupPlaylistModal();
      showToast('Playlist Error', 'No videos found in this playlist', true);
      return;
    }

    const PlaylistModal = (await import('@/components/video/PlaylistModal.svelte')).default as any;
    if (closed) return;
    container.replaceChildren();
    instance = mount(PlaylistModal, {
      target: container,
      props: {
        videos: classifyRows(playlist.videos, config, queued),
        truncated: playlist.truncated,
        hideNonJp: config.playlistHideNonJapanese ?? true,
        onCancel: () => cleanupPlaylistModal(),
        onStop: () => { stopRequested = true; },
        onSubmit: async (selected: PlaylistRow[], onProgress: (done: number, total: number) => void) => {
          busy = true;
          stopRequested = false;
          try {
            const result = await logPlaylistVideos(selected, {
              playlistTitle: playlist.title,
              lookup: (id) => fetchYouTubeVideoData(watchUrlOf(id)),
              onProgress,
              isCancelled: () => stopRequested,
            });
            const summary = bulkSummary(result, selected.length);
            showToast(summary.error ? 'Error' : 'Success', summary.message, summary.error);
          } finally {
            busy = false;
            cleanupPlaylistModal();
          }
        },
      },
    });
    requestAnimationFrame(() => place(container, btn, isInline));
  } catch (err) {
    cleanupPlaylistModal();
    showToast('Playlist Error', err instanceof Error ? err.message : String(err), true);
  }
}
