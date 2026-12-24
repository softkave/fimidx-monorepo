import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRealtimeClient, type RealtimeMessage } from "fimidx/realtime";
import { createSampleServer } from "../../sample/server.mjs";
import { seedTenant, startTestNode, type TestNode } from "./helpers.js";

describe("realtime sample app", () => {
  let node: TestNode;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    node = await startTestNode();
    const tenant = await seedTenant({ rules: [{ pattern: "chat:*", clientPublish: true }] });
    server = createSampleServer({
      projectId: tenant.project.projectId,
      kid: tenant.kid,
      privateKey: tenant.keyPair.privateKey,
      realtimeUrl: node.url,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    await node?.close();
  });

  type TokenResponse = { token: string; expiresAt: number };

  function requestToken(body: unknown, method = "POST") {
    return fetch(`${base}/api/realtime-token`, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "POST" ? JSON.stringify(body) : undefined,
    });
  }

  it("serves the page, config and SDK files but nothing outside the SDK", async () => {
    expect((await fetch(`${base}/`)).status).toBe(200);
    expect(await (await fetch(`${base}/config.json`)).json()).toEqual({ realtimeUrl: node.url });
    const sdk = await fetch(`${base}/sdk/index.js`);
    expect(sdk.status).toBe(200);
    expect(await sdk.text()).toContain("./client.js");
    expect((await fetch(`${base}/sdk/..%2Fpackage.json`)).status).toBe(404);
    expect((await fetch(`${base}/sdk/missing.js`)).status).toBe(404);
  });

  it("mints room-scoped tokens and rejects bad input", async () => {
    const ok = await requestToken({ name: "ada", room: "lobby" });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const { token, expiresAt } = (await ok.json()) as TokenResponse;
    expect(typeof token).toBe("string");
    expect(expiresAt).toBeGreaterThan(Date.now());

    expect((await requestToken({ name: "a b", room: "lobby" })).status).toBe(403);
    expect((await requestToken({ name: "ada", room: "Lobby!" })).status).toBe(403);
    expect((await requestToken(undefined, "GET")).status).toBe(405);
  });

  it("lets two browser-style clients chat through the node", async () => {
    const connect = (name: string) =>
      createRealtimeClient({
        url: node.url,
        getToken: async () => {
          const res = await requestToken({ name, room: "lobby" });
          return res.ok ? ((await res.json()) as TokenResponse).token : null;
        },
      });
    const ada = connect("ada");
    const bob = connect("bob");
    try {
      const adaRoom = ada.room("chat:lobby");
      const bobRoom = bob.room("chat:lobby");
      const received = new Promise<RealtimeMessage>((resolve) => bobRoom.onMessage(resolve));
      await Promise.all([
        new Promise((resolve) => adaRoom.onJoined(resolve)),
        new Promise((resolve) => bobRoom.onJoined(resolve)),
      ]);

      await adaRoom.publish("chat.message", { text: "hi bob" });
      const message = await received;
      expect(message.data).toEqual({ text: "hi bob" });
      expect(message.from).toMatchObject({ sub: "guest_ada", info: { name: "ada" } });

      // The token only grants this one room.
      await expect(ada.room("chat:other").publish("chat.message", { text: "x" }))
        .rejects.toMatchObject({ code: expect.any(String) });
    } finally {
      ada.close();
      bob.close();
    }
  });
});
