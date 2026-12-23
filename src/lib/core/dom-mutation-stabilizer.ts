/**
 * ── DOM Mutation Stabilizer ──────────────────────────────────────────────────
 *
 * Jiten rewraps a book's text after it renders; until it is done, positions
 * estimated from the layout are off. Only the estimate waits for it.
 */

/** Quiet time after Jiten's last change before the layout is trusted again. */
const SETTLE_MS = 300;

const isJitenNode = (node: Node): boolean => {
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const el = node as Element;
    return el.getAttribute('ajb') === 'true' || /(^|\s)jiten/i.test(el.getAttribute('class') ?? '');
};

export class DOMMutationStabilizer {
    private busyUntil = 0;
    private observer: MutationObserver | null = null;

    constructor(private readonly now: () => number = Date.now) { }

    watch(root: Node): void {
        this.observer?.disconnect();
        this.observer = new MutationObserver((mutations) => this.handle(mutations));
        this.observer.observe(root, { childList: true, subtree: true });
    }

    handle(mutations: MutationRecord[]): void {
        if (mutations.some((m) => Array.from(m.addedNodes).some(isJitenNode))) this.busyUntil = this.now() + SETTLE_MS;
    }

    get busy(): boolean {
        return this.now() < this.busyUntil;
    }

    dispose(): void {
        this.observer?.disconnect();
        this.observer = null;
        this.busyUntil = 0;
    }
}
