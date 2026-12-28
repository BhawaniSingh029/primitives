import { Component, computed, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RdxPortal } from '@radix-ng/primitives/portal';
import { useElementRegistry } from '../src/composables/use-element-registry';

interface Item {
    element: HTMLElement;
    label: string;
}

@Component({ template: '<div></div><output>{{ unrelated() }}</output>' })
class RegistryHost {
    readonly registry = useElementRegistry<Item>();
    readonly unrelated = signal(0);
}

@Component({
    imports: [RdxPortal],
    template: `
        <div #before></div>
        <button data-local type="button">Local</button>
        <div #after></div>
        <section [container]="target() === 'before' ? before : target() === 'after' ? after : null" rdxPortal>
            <button data-portalled type="button">Portalled</button>
        </section>
    `
})
class PortalledRegistryHost {
    readonly registry = useElementRegistry<Item>();
    readonly target = signal<'before' | 'after' | null>('before');
}

describe('element registry', () => {
    let fixture: ComponentFixture<RegistryHost>;
    let container: HTMLElement;
    let registry: RegistryHost['registry'];
    const item = (label: string): Item => {
        const element = document.createElement('button');
        element.textContent = label;
        container.appendChild(element);
        return { element, label };
    };

    beforeEach(async () => {
        fixture = TestBed.createComponent(RegistryHost);
        TestBed.tick();
        await fixture.whenStable();
        registry = fixture.componentInstance.registry;
        container = fixture.nativeElement.querySelector('div');
    });
    afterEach(() => fixture.destroy());

    it('orders registrations by native position rather than registration order', () => {
        const first = item('first'),
            second = item('second'),
            third = item('third');
        registry.register(third);
        registry.register(first);
        registry.register(second);
        expect(registry.items()).toEqual([first, second, third]);
        expect(registry.indexOf(third.element)).toBe(2);
    });

    it('keeps the new owner when a previous registration cleans up', () => {
        const previous = item('previous');
        const removePrevious = registry.register(previous);
        const next = { ...previous, label: 'next' };
        const removeNext = registry.register(next);
        removePrevious();
        registry.unregister(previous);
        expect(registry.items()).toEqual([next]);
        removeNext();
        expect(registry.items()).toEqual([]);
    });

    it('updates metadata without invalidating native indices or losing the original cleanup', () => {
        const original = item('first');
        const remove = registry.register(original);
        const elements = registry.elements();
        const updated = { ...original, label: 'updated' };
        expect(registry.update(updated)).toBe(true);
        expect(registry.items()).toEqual([updated]);
        expect(registry.elements()).toBe(elements);
        expect(registry.indexOf(original.element)).toBe(0);
        remove();
        expect(registry.items()).toEqual([]);
        expect(registry.update(updated)).toBe(false);
    });

    it('ignores a stale cleanup even when the same owner registers twice', () => {
        const entry = item('same owner');
        const previousCleanup = registry.register(entry);
        const currentCleanup = registry.register(entry);
        previousCleanup();
        expect(registry.items()).toEqual([entry]);
        currentCleanup();
        expect(registry.items()).toEqual([]);
    });

    it('publishes a new owner after a batched remove/register with identical native order', () => {
        const previous = item('previous');
        const remove = registry.register(previous);
        expect(registry.items()).toEqual([previous]);
        const elements = registry.elements();
        remove();
        const next = { ...previous, label: 'next' };
        registry.register(next);
        expect(registry.items()).toEqual([next]);
        expect(registry.elements()).toBe(elements);
    });

    it('keeps reactive metadata separate from collection order', () => {
        const label = signal('first');
        const entry = item('first');
        registry.register(entry);
        const metadata = computed(() => registry.items().map(() => label()));
        const elements = registry.elements();
        expect(metadata()).toEqual(['first']);
        label.set('renamed');
        expect(metadata()).toEqual(['renamed']);
        expect(registry.elements()).toBe(elements);
    });

    it('skips DOM order comparisons during an unrelated render with 500 registered items', async () => {
        for (let index = 0; index < 500; index++) registry.register(item(String(index)));
        TestBed.tick();
        await fixture.whenStable();
        const elements = registry.elements();
        expect(elements).toHaveLength(500);

        const compare = vi.spyOn(Node.prototype, 'compareDocumentPosition');
        try {
            const sibling = document.createElement('span');
            container.append(sibling);
            sibling.remove();
            fixture.componentInstance.unrelated.set(1);
            TestBed.tick();
            expect(fixture.nativeElement.querySelector('output').textContent).toBe('1');
            expect(registry.elements()).toBe(elements);
            expect(compare.mock.calls.length).toBe(0);
        } finally {
            compare.mockRestore();
        }
    });

    it('reconciles order after rendering when the items belong to a document without a Window', async () => {
        const ownerDocument = document.implementation.createHTMLDocument();
        const first = item('first'),
            second = item('second');
        ownerDocument.body.append(first.element, second.element);
        expect(ownerDocument.defaultView).toBeNull();

        registry.register(first);
        registry.register(second);
        TestBed.tick();
        await fixture.whenStable();
        expect(registry.elements()).toEqual([first.element, second.element]);

        ownerDocument.body.prepend(second.element);
        fixture.componentInstance.unrelated.set(1);
        TestBed.tick();

        expect(registry.elements()).toEqual([second.element, first.element]);
        expect(registry.indexOf(first.element)).toBe(1);
    });

    it('observes wrapper moves without re-registration or an Angular render', async () => {
        const first = item('first'),
            second = item('second');
        const wrapper = document.createElement('section');
        container.insertBefore(wrapper, first.element);
        wrapper.appendChild(first.element);
        registry.register(first);
        registry.register(second);
        expect(registry.items()).toEqual([first, second]);
        TestBed.tick();
        await fixture.whenStable();
        container.appendChild(wrapper);
        await new Promise((resolve) => setTimeout(resolve));
        expect(registry.items()).toEqual([second, first]);
    });

    it('detects connection after an early read and observes later native moves', async () => {
        const first = item('first'),
            second = item('second');
        const wrapper = document.createElement('section');
        wrapper.append(first.element, second.element);
        registry.register(first);
        registry.register(second);
        expect(registry.items()).toEqual([]);
        container.appendChild(wrapper);
        TestBed.tick();
        await fixture.whenStable();
        expect(registry.items()).toEqual([first, second]);
        wrapper.prepend(second.element);
        await new Promise((resolve) => setTimeout(resolve));
        expect(registry.items()).toEqual([second, first]);
    });

    it('removes a disconnected item and restores it when it reconnects', async () => {
        const entry = item('only');
        registry.register(entry);
        expect(registry.items()).toEqual([entry]);
        TestBed.tick();
        await fixture.whenStable();
        entry.element.remove();
        await new Promise((resolve) => setTimeout(resolve));
        expect(registry.items()).toEqual([]);
        container.appendChild(entry.element);
        await new Promise((resolve) => setTimeout(resolve));
        expect(registry.items()).toEqual([entry]);
    });

    it('observes disconnection of the whole collection and reinsertion at a new destination', async () => {
        const first = item('first'),
            second = item('second');
        const wrapper = document.createElement('section');
        container.append(wrapper);
        wrapper.append(first.element, second.element);
        registry.register(first);
        registry.register(second);
        TestBed.tick();
        await fixture.whenStable();
        expect(registry.items()).toEqual([first, second]);

        wrapper.remove();
        await new Promise((resolve) => setTimeout(resolve));
        expect(registry.items()).toEqual([]);

        const destination = document.createElement('div');
        fixture.nativeElement.append(destination);
        destination.append(wrapper);
        await new Promise((resolve) => setTimeout(resolve));
        expect(registry.items()).toEqual([first, second]);
        wrapper.prepend(second.element);
        await new Promise((resolve) => setTimeout(resolve));
        expect(registry.items()).toEqual([second, first]);
    });

    it('clears registrations on owner disposal and ignores late cleanups', () => {
        const entry = item('only');
        const remove = registry.register(entry);
        expect(registry.items()).toEqual([entry]);
        fixture.destroy();
        remove();
        registry.refresh();
        registry.register(entry);
        expect(registry.items()).toEqual([]);
    });
});

it('updates the order in the render that retargets a Portal without re-registering its item', async () => {
    const fixture = TestBed.createComponent(PortalledRegistryHost);
    const { registry, target } = fixture.componentInstance;
    TestBed.tick();
    await fixture.whenStable();

    const local = fixture.nativeElement.querySelector('[data-local]') as HTMLButtonElement;
    const portalled = fixture.nativeElement.querySelector('[data-portalled]') as HTMLButtonElement;
    registry.register({ element: local, label: 'local' });
    registry.register({ element: portalled, label: 'portalled' });
    TestBed.tick();
    expect(registry.elements()).toEqual([portalled, local]);

    target.set('after');
    TestBed.tick();
    expect(registry.elements()).toEqual([local, portalled]);
    expect(registry.indexOf(portalled)).toBe(1);

    target.set(null);
    TestBed.tick();
    expect(registry.elements()).toEqual([local]);
    expect(registry.indexOf(portalled)).toBe(-1);

    target.set('before');
    TestBed.tick();
    expect(registry.elements()).toEqual([portalled, local]);
    expect(registry.indexOf(portalled)).toBe(0);
});
