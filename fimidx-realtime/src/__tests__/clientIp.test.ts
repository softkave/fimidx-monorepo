import { describe, expect, it } from "vitest";
import { clientIpFromForwardedFor } from "../clientIp.js";
import { getRealtimeNodeConfig } from "../config.js";

describe("clientIpFromForwardedFor", () => {
  it("takes the last entry behind one proxy", () => {
    expect(clientIpFromForwardedFor("6.6.6.6, 1.1.1.1", 1)).toBe("1.1.1.1");
  });

  it("ignores client-supplied entries behind Cloudflare and fimiproxy", () => {
    expect(
      clientIpFromForwardedFor("6.6.6.6, 1.1.1.1, 172.70.0.1", 2)
    ).toBe("1.1.1.1");
  });

  it("falls back to the leftmost entry when fewer hops are present", () => {
    expect(clientIpFromForwardedFor("1.1.1.1", 2)).toBe("1.1.1.1");
  });

  it("returns undefined for an empty header", () => {
    expect(clientIpFromForwardedFor("", 1)).toBeUndefined();
    expect(clientIpFromForwardedFor(" , ", 2)).toBeUndefined();
  });

  it("defaults to one trusted hop", () => {
    expect(getRealtimeNodeConfig({}).trustedProxyHops).toBe(1);
    expect(
      getRealtimeNodeConfig({ REALTIME_TRUSTED_PROXY_HOPS: "2" })
        .trustedProxyHops
    ).toBe(2);
  });
});
