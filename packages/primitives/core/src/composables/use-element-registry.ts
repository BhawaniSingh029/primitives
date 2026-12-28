import {
    afterEveryRender,
    computed,
    DestroyRef,
    effect,
    inject,
    Injector,
    Signal,
    signal,
    untracked
} from '@angular/core';
import { compareNodeDocumentPosition, sortByDocumentPosition } from '../dom/element-order';
import { isShadowRoot } from '../dom/guards';

export interface RdxElementRegistryItem {
    readonly element: HTMLElement;
}

/** Registration and document order, independent of focus, selection, filtering and keyboard policy. */
export interface RdxElementRegistry<T extends RdxElementRegistryItem> {
    readonly items: Signal<T[]>;
    readonly elements: Signal<HTMLElement[]>;
    register(item: T): () => void;
    /** Remove this owner only; an older owner cannot remove a replacement registration. */
    unregister(owner: T): void;
    /** Replace an existing element's payload without changing its registration lifetime or index. */
    update(item: T): boolean;
    indexOf(element: HTMLElement): number;
    /** Synchronize after a DOM change made outside Angular's rendering. */
    refresh(): void;
}

/**
 * Shared collection infrastructure. DI adapters supply registrations across component/projection
 * boundaries. Metadata may contain signals; consumers read them without invalidating DOM indices.
 * Registering N items mutates one stable Map and publishes one batched collection snapshot.
 */
export function useElementRegistry<T extends RdxElementRegistryItem>(
    options: { injector?: Injector } = {}
): RdxElementRegistry<T> {
    const injector = options.injector ?? inject(Injector);
    const registrations = new Map<Node, { owner: T; item: T; token: object }>();
    const membership = signal(0);
    const order = signal(0);
    const payload = signal(0);
    let destroyed = false;
    let observer: MutationObserver | undefined;
    let roots = new Map<Node, boolean>();
    let detached: HTMLElement[] = [];

    const elements = computed(
        () => {
            membership();
            order();
            return sortByDocumentPosition([...registrations.values()].map((record) => record.item)).map(
                (item) => item.element
            );
        },
        { equal: sameOrder }
    );
    const items = computed(
        () => {
            membership();
            payload();
            return elements().map((element) => registrations.get(element)!.item);
        },
        { equal: sameOrder }
    );
    const indices = computed(() => new Map(elements().map((element, index) => [element, index])));

    const observe = () => {
        if (!observer) {
            for (const { item } of registrations.values()) {
                const Observer = item.element.ownerDocument.defaultView?.MutationObserver;
                if (!Observer) continue;
                observer = new Observer((records) => untracked(() => applyMutations(records)));
                break;
            }
            if (!observer) return;
        }

        const nextRoots = new Map<Node, boolean>();
        detached = [];
        for (const { item } of registrations.values()) {
            const element = item.element;
            // Watch the path to the document so removing a whole wrapper (including a Portal
            // host or a shadow host) is visible even when the item's immediate parent stays put.
            let parent = element.parentNode;
            while (parent && !nextRoots.has(parent)) {
                nextRoots.set(parent, false);
                parent = isShadowRoot(parent) ? parent.host : parent.parentNode;
            }
            if (!element.isConnected) {
                detached.push(element);
                // A detached view can be reinserted into a new container. Watch the document
                // subtree only while there are registrations awaiting reconnection.
                nextRoots.set(element.ownerDocument, true);
            }
        }
        if (nextRoots.size === roots.size && [...nextRoots].every(([node, subtree]) => roots.get(node) === subtree))
            return;

        observer.disconnect();
        roots = nextRoots;
        for (const [node, subtree] of roots) observer.observe(node, { childList: true, subtree });
    };

    const refresh = () => {
        if (destroyed) return;
        const current = untracked(elements);
        let connected = 0;
        for (const element of registrations.keys()) if (element.isConnected) connected++;
        if (
            connected !== current.length ||
            current.some(
                (element, index) =>
                    !element.isConnected || (index > 0 && compareNodeDocumentPosition(current[index - 1], element) > 0)
            )
        )
            order.update((value) => value + 1);
        observe();
    };

    function applyMutations(records: readonly MutationRecord[]): void {
        if (detached.some((element) => element.isConnected)) {
            refresh();
            return;
        }
        for (const { removedNodes } of records) {
            for (let index = 0; index < removedNodes.length; index += 1) {
                const node = removedNodes[index];
                // Each connected move removes the item or an ancestor from its old parent.
                // Ignore unrelated child-list changes, including siblings added to the body.
                if (roots.has(node) || registrations.has(node)) {
                    refresh();
                    return;
                }
            }
        }
    }

    // Start/re-scope observation even when no template consumes the collection snapshot.
    effect(
        () => {
            membership();
            untracked(refresh);
        },
        { injector }
    );
    // Drain queued records after Angular's DOM writes so a track-by move or Portal
    // relocation is visible to an interaction in the same task as the render.
    afterEveryRender(
        () =>
            untracked(() => {
                if (observer) applyMutations(observer.takeRecords());
                else if (registrations.size) refresh();
            }),
        { injector }
    );
    injector.get(DestroyRef).onDestroy(() => {
        destroyed = true;
        observer?.disconnect();
        roots.clear();
        detached = [];
        registrations.clear();
        membership.update((value) => value + 1);
    });

    const remove = (element: HTMLElement) => {
        registrations.delete(element);
        membership.update((value) => value + 1);
    };
    return {
        items,
        elements,
        register(item) {
            if (destroyed) return () => {};
            const previous = registrations.get(item.element);
            const token = {};
            registrations.set(item.element, { owner: item, item, token });
            if (!previous) membership.update((value) => value + 1);
            else if (previous.item !== item) payload.update((value) => value + 1);
            return () => {
                if (registrations.get(item.element)?.token === token) remove(item.element);
            };
        },
        unregister(owner) {
            if (registrations.get(owner.element)?.owner === owner) remove(owner.element);
        },
        update(item) {
            const record = registrations.get(item.element);
            if (!record || destroyed) return false;
            if (record.item !== item) {
                record.item = item;
                payload.update((value) => value + 1);
            }
            return true;
        },
        indexOf: (element) => indices().get(element) ?? -1,
        refresh
    };
}

function sameOrder<T>(previous: readonly T[], next: readonly T[]): boolean {
    return previous.length === next.length && previous.every((item, index) => item === next[index]);
}
