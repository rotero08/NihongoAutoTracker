/**
 * Code for calculating the character count inside ttu and all ttu forks
 * Takes whisper ttsu sync and Jiten into account for its calculations.
 * Only the fallback for readers without an exact position.
 */

import { countReaderChars } from '@/lib/reading/count';

export interface AdvancedCharData {
    current: number;
    total: number;
    sectionIndex: number | null;
    isPaginated: boolean;
    isLayoutDeferred?: boolean;
}

/** A block of text: the nearest block element of its text nodes, and their characters. */
export interface TextUnit {
    el: Element;
    chars: number;
}

interface Box { left: number; top: number; right: number; bottom: number }

let ttuCachedNodes: TextUnit[] = [];
let ttuCachedAccumulated: number[] = [];

// Module-level cache to track unique section IDs/classes/texts and assign sequential order integers on the fly
const seenSectionKeys = new Map<string, number>();

// Layout and style caches to avoid forced reflows (Layout Thrashing)
let cachedIsVertical = false;
let cachedIsPaginated = false;
let cachedWritingMode = '';
let cachedPadding = { left: 0, top: 0, right: 0, bottom: 0 };
let lastContainer = null as Element | null;
let lastContainerId = '';
let isCacheValid = false;

// Stopped-state cache references (Goal 3)
let lastCachedTotal = 0;

let containerObserver: MutationObserver | null = null;

// Viewport size, kept up to date by a resize listener added on first use.
let cachedVw = 1024;
let cachedVh = 768;
let resizeListener: (() => void) | null = null;

// Reusable DOM Range to completely eliminate GC allocation spikes during search loops
let reusableRange: Range | null = null;

const SKIPPED_TAGS = new Set(['RT', 'RP', 'SVG', 'FIGCAPTION', 'NOSCRIPT', 'SCRIPT', 'STYLE', 'TEMPLATE', 'NAV', 'HEADER']);
const BLOCK_TAGS = new Set([
    'P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'SECTION', 'ARTICLE',
    'TD', 'TH', 'DD', 'DT', 'PRE', 'FIGURE', 'UL', 'OL', 'TABLE', 'MAIN', 'BODY',
]);

/** Readings, pictures, the reader's menus and our own UI are not book text. */
function isSkippedElement(el: Element): boolean {
    if (SKIPPED_TAGS.has(el.tagName.toUpperCase())) return true;
    const cl = el.classList;
    if (cl.contains('ttu-illustration-container') || cl.contains('ttu-img-container') || cl.contains('menu') || cl.contains('nt-toast')) {
        return true;
    }
    return el.id === 'nt-ttu-chrono-wrapper' || el.id === 'nt-overlay';
}

function hasSkippedAncestor(node: Node, stop: Element): boolean {
    let el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    while (el && el !== stop) {
        if (isSkippedElement(el)) return true;
        el = el.parentElement;
    }
    return false;
}

function blockOf(node: Node, root: Element): Element | null {
    let el = node.parentElement;
    while (el && el !== root && !BLOCK_TAGS.has(el.tagName.toUpperCase())) el = el.parentElement;
    return el && el !== root ? el : null;
}

/**
 * The text of a container by block, in document order: every character is in
 * exactly one block, whether the book uses paragraphs, lists or plain divs.
 */
export function collectTextUnits(root: Element): TextUnit[] {
    const units: TextUnit[] = [];
    const byElement = new Map<Element, TextUnit>();
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (node.nodeType !== Node.ELEMENT_NODE) return NodeFilter.FILTER_ACCEPT;
            const el = node as Element;
            if (isSkippedElement(el)) return NodeFilter.FILTER_REJECT;
            // Glyphs shipped as images count as one character.
            return el.tagName === 'IMG' && el.classList.contains('gaiji') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const chars = node.nodeType === Node.ELEMENT_NODE ? 1 : countReaderChars(node.nodeValue ?? '');
        if (!chars) continue;
        const block = blockOf(node, root);
        if (!block) continue;
        let unit = byElement.get(block);
        if (!unit) {
            unit = { el: block, chars: 0 };
            byElement.set(block, unit);
            units.push(unit);
        }
        unit.chars += chars;
    }
    return units;
}

/** Characters of one element's text, without readings. */
function countElement(el: Element): number {
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let total = 0;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!hasSkippedAncestor(n, el)) total += countReaderChars(n.nodeValue ?? '');
    }
    return total;
}

function watchViewport() {
    if (resizeListener || typeof window === 'undefined') return;
    resizeListener = () => {
        cachedVw = window.innerWidth;
        cachedVh = window.innerHeight;
        isCacheValid = false; // Invalidate cache for layout recalculated positions
    };
    resizeListener();
    window.addEventListener('resize', resizeListener, { passive: true });
}

/**
 * Where text counts as read once past it: the page box of a paginated reader
 * (its side margins are not read text), else the window.
 */
function readBox(container: Element): Box {
    const view = { left: 0, top: 0, right: cachedVw, bottom: cachedVh };
    if (!cachedIsPaginated) return view;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return view;
    return {
        left: Math.max(view.left, rect.left + cachedPadding.left),
        top: Math.max(view.top, rect.top + cachedPadding.top),
        right: Math.min(view.right, rect.right - cachedPadding.right),
        bottom: Math.min(view.bottom, rect.bottom - cachedPadding.bottom),
    };
}

/**
 * Single source of truth for "has this rect scrolled off the read edge?" across
 * the active writing-mode / pagination axis. Reads the module-level layout caches,
 * so it allocates nothing and lets the per-character hot loop reuse one stable
 * (V8-inlinable) function instead of recreating a closure on every extract call.
 */
function isScrolledOff(rc: DOMRect, box: Box): boolean {
    if (cachedIsVertical) {
        if (cachedIsPaginated) return rc.bottom <= box.top + 0.5;
        if (cachedWritingMode === 'vertical-lr') return rc.right <= box.left + 0.5;
        return rc.left >= box.right - 0.5;
    }
    if (cachedIsPaginated) return rc.right <= box.left + 0.5;
    return rc.bottom <= box.top + 0.5;
}

/* EPUB section names in book order; their numbers alone would collide. */
const SECTION_RANKS: Record<string, number> = {
    cover: 0, fmatter: 1, titlepage: 2, caution: 3, toc: 4, prologue: 5, appendix: 15, bmatter: 20, colophon: 30, ad: 31,
};
const NAMED_SECTION = new RegExp(`(?:^|-)p-(${Object.keys(SECTION_RANKS).join('|')})(?:-(\\d+))?$`, 'i');

function indexFromId(id: string): number | null {
    const named = id.match(NAMED_SECTION);
    if (named) return SECTION_RANKS[named[1].toLowerCase()] * 10_000 + Number(named[2] ?? 0);

    // Look specifically for paragraph index first to prevent matching the first digit of parent chapter id
    const paragraphMatch = id.match(/paragraph-(\d+)/i);
    if (paragraphMatch) return parseInt(paragraphMatch[1], 10);
    const pageMatch = id.match(/(?:^|-)p-(\d+)/i);
    if (pageMatch) return 10 * 10_000 + parseInt(pageMatch[1], 10);

    // Standard sequence tracking prefixes
    const match = id.match(/ttu-id-(?:chapter-)?(\d+)/i) ?? id.match(/(\d+)$/) ?? id.match(/(\d+)/);
    return match ? parseInt(match[1], 10) : null;
}

const sectionContainers = (): Element[] => {
    const containers = Array.from(document.querySelectorAll('.book-content-container'));
    return containers.length > 0 ? containers : Array.from(document.querySelectorAll('[id^="ttu-id"], [id^="ttu-p-"]'));
};

/**
 * Calculates a sequential integer for the active section container.
 * Resolves DOM order if multiple elements exist, otherwise maps ID hashes sequentially.
 */
function getSectionIndex(container: Element): number | null {
    const containers = sectionContainers();
    if (containers.length > 1) {
        const idx = containers.indexOf(container);
        if (idx !== -1) return idx;
    }

    if (container.id) {
        const idx = indexFromId(container.id);
        if (idx !== null) return idx;
    }

    // Approach 3 (SPA Fallback): Generate a guaranteed unique key using parent URL and first paragraph text.
    // This is crucial for single-container SPA environments like Yomiyasu where IDs are absent and class names are statically reused.
    let parentUrl = '';
    try {
        if (window.top && window.top.location) {
            parentUrl = window.top.location.href;
        }
    } catch {
        parentUrl = window.location.href;
    }

    const firstP = container.querySelector('p, h1, h2, h3, h4, h5, h6, li');
    const textSignature = firstP ? (firstP.textContent || '').trim().slice(0, 120) : '';

    const firstChild = container.firstElementChild;
    const childSignature = firstChild ? firstChild.tagName + '||' + firstChild.className : '';

    const chapterKey = parentUrl + '||' + textSignature + '||' + childSignature;

    if (!seenSectionKeys.has(chapterKey)) {
        seenSectionKeys.set(chapterKey, seenSectionKeys.size);
    }
    return seenSectionKeys.get(chapterKey) ?? 0;
}

/**
 * Sets up a mutation observer to invalidate DOM and character caches only on true structural changes.
 * This completely prevents expensive DOM re-queries on simple scroll movements.
 */
function watchContainerMutations(container: Element) {
    if (containerObserver) {
        containerObserver.disconnect();
    }

    const isBlockTag = (tag: string) => /^(P|LI|H[1-6]|DIV|ARTICLE|SECTION|BODY|HTML)$/i.test(tag);

    const isJitenOrYomichan = (el: HTMLElement) => {
        const tag = el.tagName;
        if (tag === 'RT' || tag === 'RP' || tag === 'RUBY') return true;
        const cl = el.classList;
        if (cl) {
            if (cl.contains('jiten-word') || cl.contains('yomichan') || cl.contains('yomitan')) return true;
            for (let i = 0; i < cl.length; i++) {
                const c = cl[i].toLowerCase();
                if (c.indexOf('jiten') !== -1 || c.indexOf('yomi') !== -1) return true;
            }
        }
        if (el.getAttribute('ajb') === 'true') return true;
        return false;
    };

    containerObserver = new MutationObserver((mutations) => {
        let realMutation = false;
        for (let i = 0; i < mutations.length; i++) {
            const m = mutations[i];
            const target = m.target as HTMLElement;
            if (!target) continue;

            // Direct Block Filter Guard: Ignore subtree changes inside inline elements completely
            if (!isBlockTag(target.tagName)) continue;

            if (m.type === 'childList') {
                const checkNode = (node: Node): boolean => {
                    if (node.nodeType !== Node.ELEMENT_NODE) return false;
                    const el = node as HTMLElement;

                    // Ignore dictionary dynamic wrappings
                    if (isJitenOrYomichan(el)) return false;

                    const tag = el.tagName;
                    if (isBlockTag(tag)) {
                        if (el.id === 'nt-ttu-chrono-wrapper' || el.closest('#nt-ttu-chrono-wrapper')) {
                            return false;
                        }
                        return true;
                    }

                    for (let j = 0; j < el.children.length; j++) {
                        if (checkNode(el.children[j])) return true;
                    }
                    return false;
                };

                let hasBlockChange = false;
                for (let j = 0; j < m.addedNodes.length; j++) {
                    if (checkNode(m.addedNodes[j])) { hasBlockChange = true; break; }
                }
                if (!hasBlockChange) {
                    for (let j = 0; j < m.removedNodes.length; j++) {
                        if (checkNode(m.removedNodes[j])) { hasBlockChange = true; break; }
                    }
                }

                if (hasBlockChange) {
                    realMutation = true;
                    break;
                }
            } else if (m.type === 'characterData') {
                const parent = m.target.parentElement;
                if (parent) {
                    if (isJitenOrYomichan(parent)) continue;
                }
                realMutation = true;
                break;
            }
        }

        if (realMutation) {
            isCacheValid = false;
        }
    });

    containerObserver.observe(container, {
        childList: true,
        subtree: true,
        characterData: true
    });
}

export function clearExtractorCache() {
    ttuCachedNodes = [];
    ttuCachedAccumulated = [];
    isCacheValid = false;
    lastContainer = null;
    lastContainerId = '';
    lastCachedTotal = 0;
    seenSectionKeys.clear();
    if (containerObserver) {
        containerObserver.disconnect();
        containerObserver = null;
    }
}

export function disposeExtractor() {
    clearExtractorCache();
    if (resizeListener) window.removeEventListener('resize', resizeListener);
    resizeListener = null;
}

/**
 * Returns a map of { sectionIndex -> total chars } for EVERY section container
 * currently present in the DOM (not just the active one). Used to fill in totals
 * for sections the reader window slides past during fast scrolling, so the
 * whole-book position stays accurate even when chapters are not individually
 * settled on.
 */
export function extractAllSectionTotals(): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    try {
        for (const container of sectionContainers()) {
            const idx = getSectionIndex(container);
            if (idx === null) continue;
            const total = collectTextUnits(container).reduce((sum, unit) => sum + unit.chars, 0);
            if (total > 0) out.push([idx, total]);
        }
    } catch {
        // Non-fatal: gap-fill is best-effort.
    }
    return out;
}

export function extractAdvancedCharCount(
    containerSelector = '.book-content, [data-ref="container"], .reader-container, article'
): AdvancedCharData | null {
    try {
        watchViewport();
        const readerContainer = document.querySelector(containerSelector) || document.body;
        const activeContainer = readerContainer.querySelector('.book-content-container') || readerContainer;
        const currentContainerId = activeContainer.id || '';

        // Check if the container reference or its ID changed to trigger a cache refresh
        if (readerContainer !== lastContainer || currentContainerId !== lastContainerId) {
            lastContainer = readerContainer;
            lastContainerId = currentContainerId;
            isCacheValid = false;
            // Solve Detached DOM Memory Leak: Clean cached elements to prevent holding old chapters in memory
            ttuCachedNodes = [];
            ttuCachedAccumulated = [];
            watchContainerMutations(readerContainer);
        }

        // 1. Resolve Style Configurations (Cached)
        if (!isCacheValid) {
            const style = getComputedStyle(activeContainer);
            cachedWritingMode = style.writingMode || '';
            cachedIsVertical =
                cachedWritingMode === 'vertical-rl' ||
                cachedWritingMode === 'vertical-lr' ||
                readerContainer.classList.contains('book-content--writing-vertical-rl');

            const colWidth = style.columnWidth || '';
            const colCount = style.columnCount || '';

            cachedIsPaginated =
                !!document.querySelector('.book-reader-paginated, [data-view-mode="paginated"]') ||
                !!readerContainer.closest('.book-reader-paginated, [data-view-mode="paginated"]') ||
                ((colWidth !== 'auto' && colWidth !== 'none' && colWidth !== '') ||
                    (colCount !== 'auto' && colCount !== 'none' && colCount !== ''));

            const outer = getComputedStyle(readerContainer);
            cachedPadding = {
                left: parseFloat(outer.paddingLeft) || 0,
                top: parseFloat(outer.paddingTop) || 0,
                right: parseFloat(outer.paddingRight) || 0,
                bottom: parseFloat(outer.paddingBottom) || 0,
            };
        }

        // 2. Query Text-bearing Blocks
        let units = ttuCachedNodes;
        if (!isCacheValid) units = collectTextUnits(readerContainer);

        const sectionIndex = getSectionIndex(activeContainer);

        if (units.length === 0) {
            lastCachedTotal = 0;

            // Differentiate temporary loading unmounts from permanent cover/illustration pages
            const hasImages = !!readerContainer.querySelector('img, image, svg, canvas, picture, [class*="illust"], [class*="image"], [class*="img"]');
            const isDeferred = !hasImages;

            return { current: 0, total: 0, sectionIndex, isPaginated: cachedIsPaginated, isLayoutDeferred: isDeferred };
        }

        // Layout Stability Guard: If layout is not loaded, defer transition processing
        const firstParaRect = units[0].el.getBoundingClientRect();
        if (firstParaRect.width === 0 && firstParaRect.height === 0) {
            return { current: 0, total: lastCachedTotal, sectionIndex, isPaginated: cachedIsPaginated, isLayoutDeferred: true };
        }

        // 3. Cache Rebuild & Prefix Sum Calculations
        if (!isCacheValid || ttuCachedNodes !== units) {
            ttuCachedNodes = units;
            ttuCachedAccumulated = new Array(units.length);
            let acc = 0;
            for (let i = 0; i < units.length; i++) {
                acc += units[i].chars;
                ttuCachedAccumulated[i] = acc;
            }
            isCacheValid = true;
        }

        const total = ttuCachedAccumulated[ttuCachedAccumulated.length - 1] || 0;
        lastCachedTotal = total;
        const box = readBox(readerContainer);

        // 4. Binary Search for last explored paragraph
        let low = 0;
        let high = ttuCachedNodes.length - 1;
        let lastIdx = -1;

        while (low <= high) {
            const mid = Math.floor((low + high) / 2);
            const r = ttuCachedNodes[mid].el.getBoundingClientRect();
            // Unrendered nodes are treated as explored.
            const explored = r.width === 0 || r.height === 0 || isScrolledOff(r, box);

            if (explored) {
                lastIdx = mid;
                low = mid + 1;
            } else {
                high = mid - 1;
            }
        }

        let current = lastIdx >= 0 ? ttuCachedAccumulated[lastIdx] : 0;

        // 5. High-Precision Localized Sub-Paragraph Progress Tracker
        const currentIdx = lastIdx + 1;
        if (currentIdx < ttuCachedNodes.length) {
            const activeEl = ttuCachedNodes[currentIdx].el;
            const r = activeEl.getBoundingClientRect();

            // Continuous Scroll Boundary Check
            let needsSubParagraphTracking = false;
            if (cachedIsPaginated) {
                // Goal 1: Bypass text-node measurements in columns unless split or highlighted
                const isSplit = cachedIsVertical
                    ? (r.bottom > box.bottom + 0.5 || r.top < box.top - 0.5)
                    : (r.right > box.right + 0.5 || r.left < box.left - 0.5);
                needsSubParagraphTracking = isSplit || activeEl.querySelector("[class^='ttu-whispersync-line-highlight-']") !== null;
            } else {
                if (cachedIsVertical) {
                    if (cachedWritingMode === 'vertical-lr') {
                        needsSubParagraphTracking = r.left < box.left - 0.5;
                    } else {
                        needsSubParagraphTracking = r.right > (box.right + 0.5);
                    }
                } else {
                    needsSubParagraphTracking = r.top < box.top - 0.5;
                }
            }

            if (needsSubParagraphTracking) {
                const spans = activeEl.querySelectorAll("[class^='ttu-whispersync-line-highlight-']");

                // [FIX:jiten] Furigana/jiten rewraps the active paragraph so a ttu-whispersync
                // line — and even a single word — can render across a page-column break. Its
                // union getBoundingClientRect() then straddles the fold, so the all-or-nothing
                // span test (and a per-node test) wrongly drops the WHOLE line/word even though
                // most of its characters have already scrolled off — an accumulating undercount,
                // jiten-ON only. Only a per-CHARACTER rect avoids the union-box artifact, so when
                // jiten is present we count each scrolled-off character individually (the
                // dedicated branch below). Furigana renders to the side (vertical) / above
                // (horizontal) of the base, so it never shifts the scroll-axis edge the test
                // reads. The non-jiten path keeps using the span branch byte-for-byte, so
                // jiten-OFF stays exact. Same axis ladder works on ttsu / Yatsu / Yomiyasu
                // (Yomiyasu's iframe measures against its own viewport).
                const jitenActive = !!activeEl.querySelector('.jiten-word, ruby[data-furi]');

                if (spans.length > 0 && !jitenActive) {
                    spans.forEach(s => {
                        if (hasSkippedAncestor(s, activeEl)) return;
                        if (isScrolledOff(s.getBoundingClientRect(), box)) current += countElement(s);
                    });
                } else {
                    current += countScrolledOff(activeEl, box, jitenActive);
                }
            }
        }

        return { current, total, sectionIndex, isPaginated: cachedIsPaginated };
    } catch {
        // Extraction failed; signal "no data" so the caller holds last value.
        return null;
    }
}

/**
 * The scrolled-off characters of a partly read block. With Jiten, each character
 * of a node that straddles the fold is measured on its own.
 */
function countScrolledOff(block: Element, box: Box, perCharacter: boolean): number {
    if (!reusableRange) reusableRange = document.createRange();
    let count = 0;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    // Node limit removed to ensure 100% accuracy on extremely long web novel paragraphs
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const parent = n.parentElement;
        if (!parent || hasSkippedAncestor(n, block)) continue;
        const text = n.nodeValue || '';
        const chars = countReaderChars(text);
        if (!chars) continue;

        if (!perCharacter && (parent.tagName === 'SPAN' || parent.tagName === 'RUBY')) {
            // Measure the parent box directly to skip DOM range creation
            const rect = parent.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && isScrolledOff(rect, box)) count += chars;
            continue;
        }

        reusableRange.selectNodeContents(n);
        const nodeRect = reusableRange.getBoundingClientRect();
        if (nodeRect.width === 0 && nodeRect.height === 0) continue;
        // Fast path: the whole node is cleanly scrolled off.
        if (isScrolledOff(nodeRect, box)) {
            count += chars;
            continue;
        }
        if (!perCharacter) continue;

        // Node straddles the fold (or is fully below): resolve per character so a
        // line broken across a page column is counted exactly up to the fold.
        for (let k = 0; k < text.length;) {
            const ch = String.fromCodePoint(text.codePointAt(k)!);
            if (countReaderChars(ch) > 0) {
                reusableRange.setStart(n, k);
                reusableRange.setEnd(n, k + ch.length);
                const rect = reusableRange.getBoundingClientRect();
                if ((rect.width > 0 || rect.height > 0) && isScrolledOff(rect, box)) count += 1;
            }
            k += ch.length;
        }
    }
    return count;
}

