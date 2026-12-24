/**
 * Picks the client address from `X-Forwarded-For` when the node sits behind
 * `trustedHops` proxies that each append the address they saw (e.g. 2 for
 * Cloudflare in front of fimiproxy). Entries left of those are client-supplied
 * and ignored.
 */
export function clientIpFromForwardedFor(header: string, trustedHops: number) {
  const hops = header
    .split(",")
    .map((hop) => hop.trim())
    .filter(Boolean);
  if (!hops.length) return undefined;
  return hops[Math.max(0, hops.length - trustedHops)];
}
