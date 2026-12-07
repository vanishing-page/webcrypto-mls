export interface LifetimeConfig {
    maximumTotalLifetime:bigint
    validateLifetimeOnReceive:boolean
}

/**
 * Every KeyPackage leaf node, whether *this client* generated it
 * (add/join/update) or it arrived from a peer, must have a `notAfter`
 * that is not before its `notBefore`, and a window no longer than
 * `maximumTotalLifetime`. Neither check reads the clock, so both apply
 * whatever `validateLifetimeOnReceive` says.
 *
 * `validateLifetimeOnReceive` covers only the check that does read the
 * clock: that the current time falls within the window. It defaults to
 * `true`, so the check runs on peers' leaf nodes as well as this
 * client's own. This is what RFC 9420 7.3 asks for, and it is what stops
 * an expired peer credential from being replayed into the group. Set it
 * to `false` to run the current-time check only on leaf nodes this
 * client generated -- an explicit opt-out, useful for clients with an
 * untrustworthy system clock or for interop with peers that publish
 * stale KeyPackages.
 */
export const defaultLifetimeConfig:LifetimeConfig = {
    maximumTotalLifetime: 2628000n, // 1 month
    validateLifetimeOnReceive: true,
}
