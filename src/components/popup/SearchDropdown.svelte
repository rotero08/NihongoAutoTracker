<!--
  ── SearchDropdown.svelte ────────────────────────────────────────────────────
  Catalogue search dropdown for queue items: AniList novels/manga for reading
  items, and anime, TV shows or movies for watched ones.
  Shows search results when the user types in the title field. The field keeps
  the focus: it passes arrow keys, Enter and Escape to `handleKey`.
-->
<script lang="ts">
  import { searchMedia, type MediaSearchResult } from "@/lib/api/nihongotracker";
  import { searchReadingMedia } from "@/lib/nt/reads";
  import type { ReadingMediaType } from "@/lib/types";
  import type { WatchSearchType } from "@/lib/utils/media-type";

  type SearchType = "reading" | WatchSearchType;

  /** Callback when a result is selected */
  interface Props {
    /** Id of the list, for the field's `aria-controls`. */
    id: string;
    onSelect: (result: MediaSearchResult) => void;
    searchType?: SearchType;
    /** Reading items: manga are searched as manga, the rest as novels. */
    mediaType?: ReadingMediaType;
    /** A line under the results. */
    hint?: string;
    expanded?: boolean;
    /** Id of the highlighted result, for `aria-activedescendant`. */
    activeId?: string;
  }
  let {
    id,
    onSelect,
    searchType = "reading",
    mediaType = "light-novel",
    hint = "",
    expanded = $bindable(false),
    activeId = $bindable(undefined),
  }: Props = $props();

  /** Whether the dropdown is open */
  let open = $state(false);
  /** Search results */
  let results: MediaSearchResult[] = $state([]);
  /** Loading state */
  let loading = $state(false);
  /** Error state */
  let error = $state(false);
  let active = $state(-1);

  // Dynamic orientation bounds checker
  let dropdownEl = $state<HTMLDivElement | undefined>(undefined);
  let renderUpwards = $state(false);

  // Tracks the last query to prevent late-returning network requests
  let activeQueryToken = 0;

  $effect(() => {
    expanded = open;
    activeId = open && active >= 0 ? `${id}-${active}` : undefined;
  });

  $effect(() => {
    if (open && dropdownEl) {
      const rect = dropdownEl.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      // Flip layout if search results clip beyond screen limits or viewport bottom
      if (rect.bottom > viewportHeight || (viewportHeight - rect.top < rect.height)) {
        renderUpwards = true;
      } else {
        renderUpwards = false;
      }
    }
  });

  /**
   * Execute a search query.
   *
   * @param type - Catalogue to search. Defaults to the `searchType` prop; pass it
   *   explicitly right after changing an item's type, before the prop has caught up.
   */
  export async function search(query: string, type: SearchType = searchType) {
    if (query.length < 2) {
      close();
      return;
    }

    // Generate a unique token for the current query
    const currentToken = ++activeQueryToken;

    loading = true;
    error = false;
    active = -1;
    open = true;

    try {
      const searchResults =
        type !== "reading"
          ? await searchMedia({ search: query, type, perPage: 5 })
          : await searchReadingMedia(query, mediaType);

      // Guard clause: Discard if a newer search query has already been executed
      if (currentToken !== activeQueryToken) return;

      results = searchResults;
      loading = false;
    } catch {
      // Shown in the dropdown itself, apart from an empty result.
      if (currentToken !== activeQueryToken) return;
      results = [];
      error = true;
      loading = false;
    }
  }

  /** Close the dropdown and invalidate active requests */
  export function close() {
    open = false;
    active = -1;
    activeQueryToken++; // Invalidate any running network callbacks
  }

  /** Arrows move through the results, Enter picks one, Escape closes the list. */
  export function handleKey(event: KeyboardEvent): boolean {
    if (!open) return false;
    if (event.key === "Escape") {
      close();
    } else if (loading || error || results.length === 0) {
      return false;
    } else if (event.key === "ArrowDown") {
      highlight((active + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      highlight(active <= 0 ? results.length - 1 : active - 1);
    } else if (event.key === "Enter" && active >= 0) {
      choose(results[active]);
    } else {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  function highlight(index: number) {
    active = index;
    document.getElementById(`${id}-${index}`)?.scrollIntoView({ block: "nearest" });
  }

  function choose(r: MediaSearchResult) {
    onSelect(r);
    close();
  }

  /** Second line of a result: tells apart entries that share a native title. */
  function getSubtitle(r: MediaSearchResult): string {
    const primary = r.contentTitleNative;
    const alternate = [r.contentTitleEnglish, r.contentTitleRomaji].find((t) => t && t !== primary) ?? "";
    const episodes = r.episodes ? `${r.episodes} ep` : "";
    return [alternate, episodes].filter(Boolean).join(" \u2022 ");
  }
</script>

{#if open}
  <!-- Pressing inside the list must not take the focus away from the field. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="dropdown"
    class:upwards={renderUpwards}
    bind:this={dropdownEl}
    onmousedown={(e) => e.preventDefault()}
  >
    {#if loading}
      <div class="dropdown-msg" role="status">Searching...</div>
    {:else if error}
      <div class="dropdown-msg err" role="status">Search failed. Check your connection.</div>
    {:else if results.length === 0}
      <div class="dropdown-msg" role="status">No results</div>
    {/if}
    <div {id} role="listbox" aria-label="Matches">
      {#if !loading && !error}
        {#each results as r, i}
          <button
            type="button"
            class="search-item"
            class:active={i === active}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === active}
            tabindex="-1"
            onmousemove={() => (active = i)}
            onclick={() => choose(r)}
          >
            {#if r.coverImage || r.contentImage}
              <img class="cover" src={r.coverImage || r.contentImage} alt="" />
            {:else}
              <span class="cover placeholder"></span>
            {/if}
            <span class="info">
              <span class="title">
                {r.contentTitleNative || r.contentTitleEnglish || r.contentTitleRomaji || "Unknown"}
              </span>
              {#if getSubtitle(r)}
                <span class="subtitle">{getSubtitle(r)}</span>
              {/if}
            </span>
          </button>
        {/each}
      {/if}
    </div>
    {#if hint}
      <div class="dropdown-hint">{hint}</div>
    {/if}
  </div>
{/if}

<style>
  .dropdown {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    width: 100%;
    background: var(--color-surface-alt, #13131f);
    border: 1px solid var(--color-border-hover, #242d42);
    border-radius: 4px;
    z-index: 100;
    max-height: 200px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.8);
  }
  .dropdown.upwards {
    top: auto;
    bottom: calc(100% + 4px);
    box-shadow: 0 -4px 12px rgba(0, 0, 0, 0.8);
  }
  .dropdown-msg {
    padding: 6px;
    text-align: center;
    font-size: 11px;
    color: var(--color-text-dimmed, #3a4a60);
  }
  .dropdown-msg.err {
    color: var(--color-error, #f0706a);
  }
  .dropdown-hint {
    padding: 5px 6px;
    border-top: 1px solid var(--color-border, #1c2333);
    font-size: 10px;
    color: var(--color-text-muted, #7a8ca5);
  }
  .search-item {
    display: flex;
    gap: 8px;
    width: 100%;
    padding: 6px;
    border: none;
    border-bottom: 1px solid var(--color-border, #1c2333);
    background: none;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background 0.15s;
  }
  .search-item.active {
    background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  }
  .cover {
    width: 24px;
    height: 36px;
    object-fit: cover;
    border-radius: 2px;
    flex-shrink: 0;
  }
  .cover.placeholder {
    background: var(--color-border-hover, #242d42);
  }
  .info {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
    overflow: hidden;
  }
  .title {
    font-size: 11px;
    font-weight: bold;
    color: var(--color-text, #dde4f0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .subtitle {
    font-size: 10px;
    color: var(--color-text-muted, #7a8ca5);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
