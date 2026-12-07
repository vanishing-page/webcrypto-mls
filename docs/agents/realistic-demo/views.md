# Views, copy and controls

The realistic demo's page: `state.ts`, `routing.ts`, `client/index.ts`,
`client/views/` and `client/style.css`, under
`example-realistic-demo/`.

## The screen is derived

`state.ts` holds one client, not a map of them, and `view` is a
`computed` derived from `roomMissing`, `user`, `roomId` and `group`.
A new screen extends that derivation; a writable signal beside it could
disagree with it. Guard order inside it is behavior: `roomMissing` is
checked first, so a room that has expired reads as gone whatever the
other three signals still say.

`routing.ts` is pure and holds the one decision that turns a URL into a
screen. An id that fails `isValidRoomId` routes to `gone`, never to
`setup`: a mistyped invitation must not look like it worked, and a bad
id never reaches the socket.

`client/index.ts` is wiring only: it reads the route, renders the view
the `view` computed names, and catches anything thrown so a failure
never leaves the page blank. It is not unit tested, which is acceptable
only while it stays that thin.

`Setup` serves both arrivals: someone starting a room, and someone who
opened an invitation link. It tells them apart by `state.roomId.value`,
which the route has already set for the second. Only the starter's half
calls `createOwnGroup`: a locally made group puts a joiner in a room of
its own that nobody else can see, and the `view` computed would send it
straight to the room screen instead of the waiting one.

## Every view has a hook-free half

Every view splits into a presentational half driven entirely by props
and a stateful half that holds the hooks: `SetupForm` beside `Setup`,
`RoomLink` beside `ShareRoomLink`. The Node suite asserts on components
by calling them as plain functions, and a component that calls
`useSignal` throws outside a render, so the half worth asserting on
calls no hooks. A view with no local state at all, like `Room`, stays
hook-free and testable whole.

A view that reads `location` needs a fake installed on `globalThis` in
its test, as `delivery-client.ts`'s does. Better, take the varying part
as a pure function (`roomUrl(origin, roomId)` in `routing.ts`) so the
interesting half needs no fake.

## Copy is a claim about the code

The sentences a view renders are part of what this demo teaches, and no
test asserts on them, so copy is reviewed by reading it. For every
claim a view makes about what the demo does, name the line of code that
makes it true. A claim that depends on a setting is a function of that
setting: `Waiting` takes `persist`, because "close the tab and pick the
invitation up later" is true only when the session is kept (the
private key that opens the Welcome survives nowhere else).

When copy branches on a signal, mark the branch in a `data-` attribute
as well, so the Node suite can assert which one rendered without
reading the words. Assert both the mark and that the two renderings are
not the same paragraph: a test of the mark alone passes against a page
showing the wrong sentence with the right mark on it.

A `role="status"` region is rendered always, empty when it has nothing
to say, with its state in a `data-` attribute. Assistive technology
watches a live region for changes to its *contents*, so a region added
at the moment it gains text announces nothing. `CopyControl` and
`RoomLink` both confirm a copy this way, and the empty flex item it
leaves behind is deliberate.

A mark that annotates a value (the "You" beside this client's own row
in the member list and the live list) is a real element, because
generated content like `::after` is not reliably announced. Two things
follow. The space between the mark and what it annotates goes *inside*
the mark's own text, for the reason in the root `AGENTS.md`'s note on
htm. And a browser harness reading that cell takes its own text nodes
rather than its `textContent`, or the marker joins the name it is
comparing; `membersOf` in `verify-phase7.mjs` and `memberNames` in
`verify-phase8-e2e.mjs` are the shape to copy.

## Styles

`client/style.css` copies the custom-property block from
`example/style.css` rather than importing it, so the two applications
share a palette without sharing a ruleset. Change this demo's look in
`client/style.css` only; `example/style.css` belongs to the other demo.

## The controls are web components that rewrite themselves

Every form control is a `substrate-input`, a `substrate-button` or a
`check-box`, and the demo styles none of them itself. They are
registered in `client/index.ts` and nowhere else, as a constraint: the
Node suite calls views as plain functions, and both
`@substrate-system/web-component/util` (it binds
`document.querySelector` at module top level) and `check-box` (its
class extends `HTMLElement`) throw under Node. A registration import in
a view module crashes the bundle before the first test runs.

What each component then does to the DOM is invisible to the Node
suite, `tsc`, the build and lint; only the `scripts/` browser
harnesses see it, and the three components disagree:

- `substrate-input` copies the author's `class` onto the host, the
  wrapper and the inner input alike, so an unscoped `.foo` matches
  three elements. It moves `id` and `aria-*` off the host onto the
  inner input, so `#foo` resolves to the input. A hand-written `id` is
  kept only if the markup still sets one; converting the setup field
  once dropped it for the component's generated id and broke every
  harness's `#display-name`.
- `substrate-button` keeps `class` on the host and copies it to the
  inner button, so `substrate-button.foo button` resolves uniquely.
- `check-box` reads its `textContent` once, at `connectedCallback`, and
  then calls `replaceChildren()` over whatever Preact put inside it. Its
  label copy stays static: branching it on a prop or a signal renders
  nothing. It is the one control where a branch cannot be marked in a
  `data-` attribute.

A browser check targets the inner element rather than the host, and for
a submit button it has no choice: the host is taller than its button, a
centre click lands outside it, and a control relying on native form
submission gets nothing. Clicking a host works only where Preact bound
an `onClick` to that host. `SETUP_NAME_FIELD` and `SETUP_SUBMIT_BTN` at
the top of the harnesses are the shapes to copy.

In the Node suite, `findByType` names the custom-element tag
(`'substrate-input'`, `'substrate-button'`, `'check-box'`), and a
field's label is a prop on that tag rather than a sibling `<label>`.
`findByClass` is unaffected, since all three keep the author's `class`
on the host.
