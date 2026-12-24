import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { getRedisTlsOptions } from "../fimidx.redis.js";

describe("getRedisTlsOptions", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fimidx-redis-tls-"));
  const file = (name: string) => {
    const full = path.join(dir, name);
    writeFileSync(full, `${name} pem`);
    return full;
  };

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("leaves plain redis:// URLs alone", () => {
    expect(
      getRedisTlsOptions("redis://127.0.0.1:6379", {
        caFile: file("ca"),
        rejectUnauthorized: true,
      })
    ).toBeUndefined();
  });

  it("reads the CA and client certificate for rediss:// URLs", () => {
    const tls = getRedisTlsOptions("rediss://127.0.0.1:6380", {
      caFile: file("ca"),
      certFile: file("cert"),
      keyFile: file("key"),
      rejectUnauthorized: true,
    });
    expect(tls?.rejectUnauthorized).toBe(true);
    expect(String(tls?.ca)).toBe("ca pem");
    expect(String(tls?.cert)).toBe("cert pem");
    expect(String(tls?.key)).toBe("key pem");
  });

  it("uses system roots when no files are given", () => {
    expect(
      getRedisTlsOptions("rediss://redis.example.com:6380", { rejectUnauthorized: false })
    ).toEqual({ rejectUnauthorized: false });
  });
});
