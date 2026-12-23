<!-- Past sessions of the open book, grouped by volume. Styled by ReaderDashboard. -->
<svelte:options css="injected" />

<script lang="ts">
    import { charsPerHour, type HistoryGroup, type HistoryRow } from "./history";

    let {
        groups,
        linked,
        loading,
        notice,
        ondelete,
        onrefresh,
    }: {
        groups: HistoryGroup[];
        linked: boolean;
        loading: boolean;
        /** Why the list may be incomplete: offline, API key... */
        notice: string;
        ondelete: (row: HistoryRow) => void;
        onrefresh: () => void;
    } = $props();

    let confirming = $state<string | null>(null);

    const showVolumes = $derived(groups.length > 1);

    const day = (date: string | null) =>
        date ? new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "No date";
    const mins = (minutes: number) => `${Math.max(1, Math.round(minutes))}m`;

    function ask(e: Event, id: string | null) {
        if (!e.isTrusted) return;
        confirming = id;
    }

    function remove(e: Event, row: HistoryRow) {
        if (!e.isTrusted) return;
        confirming = null;
        ondelete(row);
    }

    function refresh(e: Event) {
        if (!e.isTrusted) return;
        onrefresh();
    }
</script>

<details class="nt-ttu-history">
    <summary>Past Sessions History</summary>
    <div class="nt-ttu-history-list">
        {#if !linked}
            <div class="nt-ttu-history-hint">Link the book to see your NihongoTracker history</div>
        {:else}
            <div class="nt-ttu-history-hint">
                <span>{loading ? "Loading..." : notice || "Your NihongoTracker history"}</span>
                <button type="button" class="nt-ttu-history-refresh" onclick={refresh} disabled={loading}>Refresh</button>
            </div>
        {/if}

        {#if groups.length === 0 && !loading}
            <div class="nt-ttu-history-empty">No past sessions yet</div>
        {/if}

        {#each groups as group (group.volume)}
            {#if showVolumes}
                <div class="nt-ttu-history-volume">
                    <span>{group.volume === null ? "No volume" : `Vol ${group.volume}`}</span>
                    <span>{mins(group.minutes)} · {group.chars} chars</span>
                </div>
            {/if}
            {#each group.rows as row (row.source + row.id)}
                <div class="nt-ttu-history-item">
                    {#if confirming === row.id}
                        <span>Delete this session?</span>
                        <button type="button" class="nt-ttu-history-del" onclick={(e) => remove(e, row)}>Delete</button>
                        <button type="button" class="nt-ttu-history-keep" onclick={(e) => ask(e, null)}>Keep</button>
                    {:else}
                        <span>{day(row.date)}</span>
                        <span>{mins(row.minutes)}</span>
                        <span><span class="nt-ttu-chars-value">{row.chars}</span> chars</span>
                        {#if row.chars > 0 && row.minutes >= 1}
                            <span class="nt-ttu-history-speed">{charsPerHour(row.chars, row.minutes)}/h</span>
                        {/if}
                        {#if row.source === "pending" && linked}
                            <span class="nt-ttu-history-pending">not sent</span>
                        {/if}
                        {#if row.source !== "server"}
                            <button type="button" class="nt-ttu-history-del" onclick={(e) => ask(e, row.id)} title="Delete session">×</button>
                        {/if}
                    {/if}
                </div>
            {/each}
        {/each}
    </div>
</details>
