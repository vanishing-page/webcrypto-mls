# example-shared

Modules imported by both `example/` and `example-realistic-demo/client/`.
Nothing here is published; `tsconfig.build.json` excludes the directory.

## Two consumers, so every edit is two edits

A change made for one demo lands in the other with no call site to warn
you. Before editing, `grep -rn` the export across both `example/` and
`example-realistic-demo/client/` and decide for both. When the two want
different behaviour, the difference goes in a prop or an argument
rather than a branch on which page is asking.

Give a shared component a default only where every caller wants it.
`HowToUse` defaults `steps` to the multi-device page's order, so a page
with a different order shows another page's instructions unless it
passes its own, and no test can catch that, because copy is never
asserted on.

A shared component that renders a custom element puts a requirement on
both entry files. `StoragePanel`'s button is a `substrate-button`, so
`example/index.ts` imports `@substrate-system/button` for registration
exactly as the realistic demo's entry does; an unregistered element
does not render at all. Styling is asymmetric: the realistic demo
imports the package stylesheets, and `example/style.css` keeps them
out on purpose. Its bare `button` rule already reaches the inner
`<button>`, and the package sheet would restyle pages that asked for no
change.

## The two stores are one database schema

`createMemberStore` and `createSessionStore` are separate stores in the
same IndexedDB schema, created by one `onupgradeneeded`, so a page gets
whichever it asks for without an upgrade. Bump `PERSISTENCE_DB_VERSION`
exactly when the library changes the shape of `ClientState` (a change
to a `ClientState` type in `src/` needs a bump here too), and leave it
alone when only adding a store. The upgrade clears every store
`staleStoresOnUpgrade` names, so an old session is discarded rather
than misread.

Each store is bound to a named database, and every page owns its own
name. `loadAllMembers` returns every record and the caller deletes what
it cannot classify, so two pages sharing a name delete each other's
members as stale.

The session store keeps its one connection open; the member store does
not. The asymmetry is deliberate and explained where it lives -- an
IndexedDB delete blocks rather than fails while a connection is open.

## What a persisted record deliberately omits

`ClientState.clientConfig` holds function values that structured clone
cannot copy, so it is stripped on the way out and rebuilt on the way
back in from `demoClientConfig` (`example-shared/demo-client-config.ts`),
the same config both demos pass to `createGroup`/`joinGroup`. Keep the
two in step: a restore that rebuilds a different config than the group
was created under is a silent behavior change. `demoClientConfig` is
where the demos' accept-all `authService` is named.

The pure halves -- `sessionRecord`, `isRestorableSession`,
`partitionRestorableRecords`, `restoredUsersFromRecords` -- take and
return plain data and are unit tested in Node, from `test/example/` and
`test/example-realistic-demo/`. Put new logic on that side of the line;
the store wrappers are the part no Node fake can check, since none
model a blocked delete.
