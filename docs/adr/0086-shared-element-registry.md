# ADR 0086: Share element registration and document order across navigation models

- Status: Accepted
- Date: 2026-11-17
- Decision owners: Radix NG maintainers
- Related: ADR 0001, ADR 0014, ADR 0057, packages/primitives/core/src/composables/use-element-registry.ts, packages/primitives/composite/src/composite-list.ts, packages/primitives/combobox/src/combobox-engine.ts

## Context

Composite observes DOM moves and maintains memoized indices. Combobox's separate registry sorted only
on registration/removal. Angular's tracked `@for` can move existing views without either operation:
the DOM becomes c, b, a while Combobox and Autocomplete still navigate a, b, c.

Registration has the same lifetime and ordering requirements across roving tabindex and
`aria-activedescendant`. Selection, filtering, disabled handling and focus ownership differ.
Angular [queries never pierce component boundaries](https://angular.dev/guide/components/queries), so
signal queries cannot discover every option rendered inside consumer wrapper components.

## Decision

Core's `useElementRegistry` owns one stable element-keyed Map, connected document order and a memoized
element-to-index map. Registration returns a generation-checked cleanup. Explicit removal checks the
original owner, so a late cleanup cannot remove a replacement registered on the same native element.
`update` replaces a registered payload without replacing its owner or lifetime. Metadata may contain
signals; consumers read them reactively without invalidating the document-order/index cache.

Batched membership effects initialize observation even when the snapshot has no consumers.
Each registry observes child-list changes on the registered elements' ancestor paths up to their
documents, including paths through shadow hosts. This catches moves of containers and Portal hosts
even when all the registered elements keep their immediate parents.

The Angular render hook drains queued mutation records after DOM writes. Movement or removal of a
registered element or one of its ancestors triggers order reconciliation. The observer callback
handles external mutations. While a registry has detached elements, it also observes their owner
documents' subtrees so reinsertion into a new container is visible. The render hook checks those
detached elements for reconnection, including insertion into a new shadow tree.

For documents without a usable observer, such as documents created with `createHTMLDocument()`,
the render hook calls `refresh`. Consumers can call `refresh` for immediate synchronization after
external DOM work. Observers and registrations are disposed with the owner's `DestroyRef`.
[HTML Standard on `defaultView`](https://html.spec.whatwg.org/multipage/nav-history-apis.html#dom-document-defaultview)

CompositeList delegates registration and ordering to core, retaining its metadata-map adapter.
Combobox's shared engine uses the same registry, including Autocomplete. CompositeRoot continues to
own roving tabindex, move-focus repair and keyboard policy; the engine continues to own filtering,
selection and virtual highlight. Reordering preserves the logical highlighted item. Virtualized
navigation continues to use data indices rather than the rendered DOM window.

DI registration and Composite's explicit projected-item owner remain the boundary adapters. Signal
queries can describe parts inside a known template; they do not replace cross-component registration.
The existing Composite order-helper exports forward to core for compatibility.

## Consequences

Tracked option moves update all three consumers consistently. Registrations mutate a stable Map.
Membership or order changes invalidate the sorted snapshot and its index. Metadata updates reuse
the native indices.

A child-list change on a shared ancestor such as `body` queues a record for each observing registry.
For connected collections, unrelated changes require inspecting the records and leave the order
cache valid. Registries with detached elements also pay for their connection checks and the wider
temporary observation scope. The registry supplies order and indices for the navigation policies
owned by its consumers.

## Verification

Core tests cover registration, replacement ownership, payload updates, disposal, connection,
native wrapper moves, Portal retargeting and order reconciliation in a document without a Window.
Composite retains its tracked/group reorder and focus tests. Shared-engine
tests reorder options inside child component templates and update disabled/text metadata while
retaining native instances. The Combobox Reorder story drives browser checks for native identity,
DOM-order navigation, input focus and `aria-activedescendant`. Composite, Combobox and Autocomplete
participate in the affected browser catalog.

The browser benchmarks measure an unrelated sibling render in Composite and Combobox. The Composite
Portal benchmark compares ten mount/unmount cycles with an empty page, twenty live collections of
fifty items, and twenty collections with one retained outside the document.

## Base UI references

- `packages/react/src/internals/composite/list/CompositeList.tsx` — ordered registration and scoped
  observation of moves.
- `packages/react/src/combobox/root/ComboboxRoot.tsx` — virtual highlight, filtering and selection
  remain widget policies above registration.
