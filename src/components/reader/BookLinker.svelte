<!-- Link the open book to its NihongoTracker catalogue entry. Styled by ReaderDashboard. -->
<svelte:options css="injected" />

<script lang="ts">
    import type { MediaSearchResult } from "@/lib/api/nihongotracker";
    import { bg } from "@/lib/messaging/client";
    import type { ReadingMediaType, TTULinkedBook } from "@/lib/types";

    let {
        link,
        volume,
        suggestion,
        mediaType,
        onlink,
        onunlink,
        onvolume,
    }: {
        link: TTULinkedBook | null;
        volume: number;
        suggestion: string;
        mediaType: ReadingMediaType;
        onlink: (media: MediaSearchResult, volume: number) => void;
        onunlink: () => void;
        onvolume: (volume: number) => void;
    } = $props();

    /** Searching again while linked. */
    let relinking = $state(false);
    let typed = $state<string | null>(null);
    let results = $state.raw<MediaSearchResult[]>([]);
    let searching = $state(false);
    let searchError = $state("");
    let editingVolume = $state(false);
    let volumeText = $state("");
    let unlinkHovered = $state(false);
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let sequence = 0;

    const query = $derived(typed ?? suggestion);
    const showSearch = $derived(!link || relinking);

    const nativeTitle = (m: MediaSearchResult) =>
        m.title?.contentTitleNative || m.contentTitleNative || m.title?.contentTitleRomaji || m.contentTitleRomaji || "Unknown";

    const cover = (m: MediaSearchResult) => {
        const url = m.coverImage || m.contentImage || "";
        return /^https:\/\//i.test(url) ? url : "";
    };

    function autofocus(node: HTMLInputElement) {
        node.focus();
        node.select();
    }

    function search(text: string, instant = false) {
        clearTimeout(debounce);
        const wanted = text.trim().slice(0, 200);
        const mine = ++sequence;
        searchError = "";
        if (wanted.length < 2) {
            results = [];
            searching = false;
            return;
        }
        const run = async () => {
            const reply = await bg({ action: "NT_SEARCH", mediaType, query: wanted });
            if (mine !== sequence) return;
            searching = false;
            results = reply.ok ? reply.results : [];
            if (!reply.ok) searchError = reply.code === "auth" ? "Check your API key in the settings" : reply.error;
            else if (reply.results.length === 0) searchError = "Nothing found";
        };
        searching = true;
        if (instant) void run();
        else debounce = setTimeout(run, 400);
    }

    function closeSearch() {
        clearTimeout(debounce);
        sequence++;
        results = [];
        searching = false;
        searchError = "";
        typed = null;
        relinking = false;
    }

    function relink(e: Event) {
        if (!e.isTrusted) return;
        relinking = true;
        typed = link?.mediaData?.contentTitleNative || suggestion;
        search(typed, true);
    }

    function choose(e: Event, media: MediaSearchResult) {
        if (!e.isTrusted) return;
        closeSearch();
        onlink(media, volume);
    }

    function unlink(e: Event) {
        if (!e.isTrusted) return;
        closeSearch();
        onunlink();
    }

    function editVolume(e: Event) {
        if (!e.isTrusted) return;
        volumeText = String(volume);
        editingVolume = true;
    }

    function commitVolume(e: Event) {
        if (!e.isTrusted || !editingVolume) return;
        editingVolume = false;
        const next = Number(volumeText.replace(/\D/g, ""));
        if (next >= 1 && next !== volume) onvolume(next);
    }

    function volumeKey(e: KeyboardEvent) {
        if (!e.isTrusted) return;
        if (e.key === "Enter") commitVolume(e);
        else if (e.key === "Escape") editingVolume = false;
        else return;
        e.preventDefault();
    }

    function searchKey(e: KeyboardEvent) {
        if (!e.isTrusted || e.key !== "Escape") return;
        e.preventDefault();
        closeSearch();
    }
</script>

{#snippet volumePill()}
    {#if editingVolume}
        <input
            type="text"
            inputmode="numeric"
            class="nt-ttu-vol-input"
            aria-label="Volume"
            bind:value={volumeText}
            onblur={commitVolume}
            onkeydown={volumeKey}
            use:autofocus
        />
    {:else}
        <button type="button" class="nt-ttu-vol-pill" onclick={editVolume} title="Volume">Vol {volume}</button>
    {/if}
{/snippet}

<div class="nt-ttu-linker">
    {#if !showSearch && link}
        <div class="nt-ttu-link-compact">
            <button type="button" class="nt-ttu-btn-text nt-ttu-link-compact-inner" onclick={relink} title="Click to edit">
                <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                <span>{link.mediaData?.contentTitleNative || link.mediaData?.contentTitleRomaji || link.mediaData?.contentTitleEnglish || "Linked"}</span>
            </button>
            {@render volumePill()}
            <button
                type="button"
                class="nt-ttu-unlink-btn"
                onclick={unlink}
                onmouseenter={() => (unlinkHovered = true)}
                onmouseleave={() => (unlinkHovered = false)}
                title="Unlink Media"
            >
                <svg viewBox="0 0 24 24">
                    <path d="M9 17H7A5 5 0 0 1 7 7h2" />
                    <path d="M15 7h2a5 5 0 1 1 0 10h-2" />
                    <line x1="8" y1="12" x2="16" y2="12" />
                    {#if unlinkHovered}<line x1="2" y1="2" x2="22" y2="22" />{/if}
                </svg>
            </button>
        </div>
    {:else}
        <div class="nt-ttu-link-edit">
            <div class="nt-ttu-link-edit-row">
                <div class="nt-ttu-link-wrap">
                    <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                    <input
                        type="text"
                        class="nt-ttu-link-input"
                        placeholder="Search NihongoTracker..."
                        value={query}
                        oninput={(e) => {
                            typed = e.currentTarget.value;
                            search(typed);
                        }}
                        onfocus={() => results.length === 0 && !searching && search(query)}
                        onblur={() => setTimeout(closeSearch, 200)}
                        onkeydown={searchKey}
                        spellcheck="false"
                        autocomplete="off"
                    />
                </div>
                <div class="nt-ttu-link-vol-anchor">{@render volumePill()}</div>
            </div>
            {#if searching || results.length > 0 || searchError}
                <!-- Keep the input focused while a result is clicked. -->
                <div class="nt-ttu-link-results" role="presentation" onmousedown={(e) => e.preventDefault()}>
                    {#if searching}
                        <div class="nt-ttu-link-status">Searching...</div>
                    {:else if searchError}
                        <div class="nt-ttu-link-status">{searchError}</div>
                    {:else}
                        {#each results as m (m.contentId)}
                            <button type="button" class="nt-ttu-btn-text nt-ttu-link-item" onclick={(e) => choose(e, m)}>
                                {#if cover(m)}
                                    <img class="nt-ttu-link-cover" src={cover(m)} alt="" referrerpolicy="no-referrer" />
                                {:else}
                                    <span class="nt-ttu-link-cover nt-ttu-link-nocover"></span>
                                {/if}
                                <span class="nt-ttu-link-t">{nativeTitle(m)}</span>
                            </button>
                        {/each}
                    {/if}
                </div>
            {/if}
        </div>
    {/if}
</div>
