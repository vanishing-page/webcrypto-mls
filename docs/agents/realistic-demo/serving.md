# Serving the page: the Worker's one exit

How the Worker answers HTTP and what policy every answer carries:
the default export in `example-realistic-demo/index.ts`,
`securityHeaders` in `room-logic.ts`, and the `assets` block of
`wrangler.jsonc`.

## Every reply goes through `route`

The default export's `fetch` is two lines: call `route`, then hand what
comes back to `withSecurityHeaders`. Add a reply as a new branch of
`route`, so it ships with the policy; a reply returned from `fetch`
directly would ship without one. The policy itself is `securityHeaders`
in `room-logic.ts`, pure and unit tested like every other rule there.

Because the headers come from the Worker, `run_worker_first` is `true`
and the Worker serves the client itself through the `ASSETS` binding.
Scoping it back to `/api/*` drops the policy from the SPA shell and
every asset while leaving the API looking fine.

## The CSP holds only for a client with nothing inline

`Content-Security-Policy` is `default-src 'none'` with `'self'` for
scripts and styles, which holds only while the client has no inline
script and no `style=` attribute. Adding either breaks the page in a
browser and nowhere else (the Node suite and `probe.mjs` both still
pass), so a change to how the client is rendered gets a load of the
built page on :8787 with the console open (`testing.md`, "Two origins
to run the pages on").
