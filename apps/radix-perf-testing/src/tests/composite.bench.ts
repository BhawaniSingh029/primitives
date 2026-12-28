import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { RdxCompositeItem, RdxCompositeRoot } from '@radix-ng/primitives/composite';
import { RdxPortal } from '@radix-ng/primitives/portal';
import { afterAll, describe, expect, it } from 'vitest';
import { BenchInteractionContext, benchmark, BenchmarkResult } from '../harness/benchmark';
import { writeResults } from '../harness/reporter';

const FILE = 'composite.bench.ts';
// 50 = typical roving-focus list (menu / toolbar / radio group); 1000 = non-virtualized worst case
// (a large select/combobox). Registration is derived from a stable element→registration Map + a tick
// counter, so mounting N items is ~O(n log n) (the document-order sort), not the O(n^2) an
// array-copy-per-registration would cost. Track both so a regression in either is visible.
const COUNTS = [50, 1000];
const PORTAL_CYCLES = 10;
const PORTAL_WORKLOADS = [
    { name: 'empty page', collections: 0, detached: 0 },
    { name: '20 connected collections', collections: 20, detached: 0 },
    { name: '19 connected collections and 1 detached', collections: 20, detached: 1 }
];

// N composite items under one root. Mounting exercises the full registration pipeline (roving
// tabindex, DOM-order sort, and the reorder MutationObserver). No styles — we track the machinery +
// DOM cost, not CSS.
@Component({
    changeDetection: ChangeDetectionStrategy.Eager,
    selector: 'composite-list-bench',
    standalone: true,
    imports: [RdxCompositeRoot, RdxCompositeItem],
    template: `
        <span>{{ unrelated() }}</span>
        <div rdxCompositeRoot>
            @for (item of items(); track item) {
                <button rdxCompositeItem type="button">{{ item }}</button>
            }
        </div>
    `
})
class CompositeListBench {
    readonly items = signal<number[]>([]);
    readonly unrelated = signal(0);

    setCount(n: number): void {
        this.items.set(Array.from({ length: n }, (_, i) => i));
    }

    reverse(): void {
        this.items.update((current) => [...current].reverse());
    }
}

// OnPush keeps the collections idle while their parent's unrelated Portal changes.
@Component({
    selector: 'composite-portal-list-bench',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [RdxCompositeRoot, RdxCompositeItem],
    template: `
        <div rdxCompositeRoot>
            @for (item of items; track item) {
                <button rdxCompositeItem type="button">{{ item }}</button>
            }
        </div>
    `
})
class CompositePortalListBench {
    protected readonly items = Array.from({ length: 50 }, (_, index) => index);
}

@Component({
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [CompositePortalListBench, RdxPortal],
    template: `
        <div #collectionContainer>
            @for (collection of collections(); track collection) {
                <composite-portal-list-bench
                    [container]="collection < detached() ? null : collectionContainer"
                    rdxPortal
                />
            }
        </div>
        @if (portalOpen()) {
            <div rdxPortal>Unrelated portal content</div>
        }
    `
})
class CompositePortalBench {
    protected readonly collections = signal<number[]>([]);
    protected readonly detached = signal(0);
    protected readonly portalOpen = signal(false);

    configure(count: number, detached: number): void {
        this.collections.set(Array.from({ length: count }, (_, index) => index));
        this.detached.set(detached);
    }

    togglePortal(context: BenchInteractionContext): void {
        for (let cycle = 0; cycle < PORTAL_CYCLES; cycle++) {
            this.portalOpen.set(true);
            context.tick();
            this.portalOpen.set(false);
            context.tick();
        }
    }
}

describe('Composite', () => {
    const rows: BenchmarkResult[] = [];

    afterAll(async () => {
        await writeResults(FILE, rows);
    });

    for (const count of COUNTS) {
        it(`mount (${count} items)`, async () => {
            const result = await benchmark<CompositeListBench>(`Composite mount (${count} items)`, () => ({
                component: CompositeListBench,
                prepare: (instance) => instance.setCount(count)
            }));
            rows.push(result);

            expect(result.duration.median).toBeGreaterThan(0);
        });
    }

    it('renders a sibling without changing 500 items', async () => {
        const result = await benchmark<CompositeListBench>('Composite sibling render (500 items)', () => ({
            component: CompositeListBench,
            prepare: (instance) => instance.setCount(500),
            interact: (instance) => instance.unrelated.set(1)
        }));
        rows.push(result);
        expect(result.renders).toBe(1);
    });

    for (const { name, collections, detached } of PORTAL_WORKLOADS) {
        it(`mounts and removes an unrelated Portal with ${name}`, async () => {
            const result = await benchmark<CompositePortalBench>(
                `Composite Portal x${PORTAL_CYCLES} (${name})`,
                () => ({
                    component: CompositePortalBench,
                    prepare: (instance) => instance.configure(collections, detached),
                    interact: (instance, context) => instance.togglePortal(context)
                })
            );
            rows.push(result);
            expect(result.renders).toBe(PORTAL_CYCLES * 2);
        });
    }

    // Measure the cost of deriving the new order when Angular reuses and moves existing views.
    it(`reorder (1000 items)`, async () => {
        const result = await benchmark<CompositeListBench>(`Composite reorder (1000 items)`, () => ({
            component: CompositeListBench,
            prepare: (instance) => instance.setCount(1000),
            interact: (instance) => instance.reverse()
        }));
        rows.push(result);

        expect(result.duration.median).toBeGreaterThan(0);
    });
});
