# 15: The interop adapter covers external joins, PSKs, branch and reinit

**What to build:** spec stories 16 and 17, second half. Implement the
`mls_client.proto` RPCs that ticket 14 left out: GroupInfo export and
external join (including resync), external and resumption PSK
proposals and PSK storage, branch, and reinit (propose, commit,
Welcome and join). Each case that now passes comes off the
known-failures file in this change.

Two spec items gate cases here:

- If ticket 10 has not landed, branches with new extensions stay on
  the list with a reason pointing at ticket 10.
- If ticket 11 has not landed, external joins with PSKs stay on the
  list with a reason pointing at ticket 11.

If either has landed, its cases are expected to pass. Any case that
fails because of a defect in this package, rather than a missing
feature, goes on the list with its reason and is reported in the
ticket's comments as a candidate new ticket. Do not fix it here.

**Blocked by:** 14

**Touches:** the adapter under `interop/mls-client/`, its
known-failures file

**Status:** done

- [x] The external join, PSK, branch and reinit scenarios from the
      adopted configs run against OpenMLS.
- [x] Every one of those cases passes, or is listed in the
      known-failures file with a reason pointing at ticket 10, ticket
      11, a deliberate difference, or a newly found defect.
- [x] No case on the known-failures file points at ticket 15.
- [x] The local run exits 0, and the adapter's tsconfig typechecks
      with no errors.
