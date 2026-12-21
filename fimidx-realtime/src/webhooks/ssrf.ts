import dns from "node:dns";
import net from "node:net";

/** The destination is not allowed; retrying will not help. */
export class WebhookBlockedError extends Error {
  readonly name = "WebhookBlockedError";
}

function blockedV4(address: string) {
  const [a, b, c] = address.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function blockedV6(address: string) {
  const lower = address.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  const dotted = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return blockedV4(dotted[1]);
  const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return blockedV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }

  // fc00::/7 unique local, fe80::/10 link local, ff00::/8 multicast.
  return /^(f[cd]|fe[89ab]|ff)/.test(lower);
}

/** True for loopback, private, link-local, multicast and unspecified addresses. */
export function isBlockedAddress(address: string) {
  const family = net.isIP(address);
  if (family === 4) return blockedV4(address);
  if (family === 6) return blockedV6(address);
  return true;
}

/**
 * A `lookup` for outbound requests that refuses to connect to blocked
 * addresses. Checking at connect time, not before, defeats DNS rebinding.
 */
export const safeLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const list = addresses as dns.LookupAddress[];
    const blocked = list.find((entry) => isBlockedAddress(entry.address));
    if (blocked || list.length === 0) {
      return callback(
        new WebhookBlockedError("Webhook host resolves to a blocked address"),
        "",
        4
      );
    }

    if (options.all) {
      return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(
        null,
        list
      );
    }

    callback(null, list[0].address, list[0].family);
  });
};
