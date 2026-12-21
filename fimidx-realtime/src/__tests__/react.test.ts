// @vitest-environment jsdom
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, Component, createElement, StrictMode, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import WebSocket from "ws";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createRealtimeClient, defineRealtimeEvents, type RealtimeClient } from "fimidx/realtime";
import {
  RealtimeProvider,
  usePresence,
  usePresenceState,
  useRealtimeEvent,
  useRealtimeResync,
  useRealtimeRoom,
  useRealtimeRoomState,
  useRealtimeStatus,
} from "fimidx/realtime/react";
import { getRealtimeRoomConnectionCount } from "fimidx-core/realtime/membership";
import { publishToRoom } from "fimidx-core/realtime/publish";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import { connectAuthed, join, seedTenant, startTestNode, type TestNode, type TestTenant } from "./helpers.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const h = createElement;

const pageEvents = defineRealtimeEvents({
  "page.updated": {
    parse(data: unknown) {
      const revision = (data as { revision?: unknown } | null)?.revision;
      if (typeof revision !== "number") throw new Error("revision must be a number");
      return { revision };
    },
  },
});

describe("realtime React hooks", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let node: TestNode;
  let tenant: TestTenant;
  const clients: RealtimeClient[] = [];
  const roots: { root: Root; container: HTMLElement }[] = [];

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    node = await startTestNode();
    tenant = await seedTenant({
      redis,
      rules: [{ pattern: "page:*", presence: true, clientPublish: true }],
    });
  });

  afterEach(async () => {
    for (const { root, container } of roots.splice(0)) {
      try {
        await act(async () => root.unmount());
      } catch {
        // Already unmounted or failed to render.
      }
      container.remove();
    }
    for (const client of clients.splice(0)) client.close();
  });

  afterAll(async () => {
    await node?.close();
    await redis?.close();
  });

  const grants = [{ room: "page:*", ops: ["subscribe" as const, "presence" as const, "publish" as const] }];

  function makeClient(sub = "reader", url: string | (() => string) = node.url) {
    const client = createRealtimeClient({
      url,
      getToken: () => tenant.token({ sub, grants, info: { name: sub } }),
      WebSocket: WebSocket as never,
      reconnect: { initialDelayMs: 40, maxDelayMs: 200 },
    });
    clients.push(client);
    return client;
  }

  async function mount(element: ReactNode) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container, { onCaughtError: () => {} });
    roots.push({ root, container });
    await act(async () => root.render(element));
    return {
      container,
      render: (next: ReactNode) => act(async () => root.render(next)),
      unmount: async () => {
        await act(async () => root.unmount());
        roots.splice(roots.findIndex((r) => r.root === root), 1);
        container.remove();
      },
    };
  }

  /** Lets timers and socket events run inside act until `check` passes. */
  async function eventually(check: () => boolean | Promise<boolean>, timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      let ok = false;
      await act(async () => {
        await sleep(15);
        ok = await check();
      });
      if (ok) return;
      if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    }
  }

  const count = (room: string) =>
    getRealtimeRoomConnectionCount(redis, tenant.project.projectId, room);
  const serverPublish = (room: string, revision: number) =>
    publishToRoom(redis, {
      projectId: tenant.project.projectId,
      room,
      event: "page.updated",
      data: { revision },
      from: { server: true },
    });

  async function metric(name: string) {
    const body = await (await fetch(`${node.adminUrl}/metrics`)).text();
    const line = body.split("\n").find((l) => l.startsWith(`${name} `));
    return Number(line?.split(" ")[1] ?? 0);
  }

  function Page(props: { id: string; label?: string; seen: string[] }) {
    const room = useRealtimeRoom(`page:${props.id}`, { events: pageEvents });
    const state = useRealtimeRoomState(room);
    const status = useRealtimeStatus();
    const [revision, setRevision] = useState(0);
    useRealtimeEvent(room, "page.updated", (data) => {
      setRevision(data.revision);
      props.seen.push(`${props.label ?? ""}${data.revision}`);
    });
    return h("p", { id: "out" }, `${status}/${state}/${revision}`);
  }

  const out = (container: HTMLElement) => container.querySelector("#out")?.textContent;

  it("joins on mount, delivers typed events to handlers and leaves on unmount", async () => {
    const client = makeClient();
    const seen: string[] = [];
    const view = await mount(
      h(RealtimeProvider, { client }, h(Page, { id: "one", seen })),
    );
    await eventually(() => out(view.container) === "open/joined/0");
    expect(await count("page:one")).toBe(1);

    await serverPublish("page:one", 7);
    await eventually(() => out(view.container) === "open/joined/7");
    expect(seen).toEqual(["7"]);

    await view.unmount();
    await eventually(async () => (await count("page:one")) === 0);
    // Handlers are gone: later events reach nobody.
    await serverPublish("page:one", 8);
    await sleep(100);
    expect(seen).toEqual(["7"]);
  });

  it("shares one membership between components and leaves with the last one", async () => {
    const client = makeClient();
    const a: string[] = [];
    const b: string[] = [];
    const view = await mount(
      h(
        RealtimeProvider,
        { client },
        h(Page, { id: "shared", label: "a", seen: a }),
        h(Page, { id: "shared", label: "b", seen: b }),
      ),
    );
    await eventually(async () => (await count("page:shared")) === 1);
    await serverPublish("page:shared", 1);
    await eventually(() => a.length === 1 && b.length === 1);

    // Drop one of the two components.
    await view.render(
      h(RealtimeProvider, { client }, h(Page, { id: "shared", label: "a", seen: a })),
    );
    await sleep(100);
    expect(await count("page:shared")).toBe(1);
    await serverPublish("page:shared", 2);
    await eventually(() => a.length === 2);
    expect(b).toEqual(["b1"]);

    await view.unmount();
    await eventually(async () => (await count("page:shared")) === 0);
  });

  it("doesn't leave and rejoin under StrictMode's double effects", async () => {
    const client = makeClient();
    const seen: string[] = [];
    const joinsBefore = await metric("realtime_joins_total");
    const view = await mount(
      h(StrictMode, null, h(RealtimeProvider, { client }, h(Page, { id: "strict", seen }))),
    );
    await eventually(() => out(view.container) === "open/joined/0");
    await sleep(100);
    expect(await count("page:strict")).toBe(1);
    expect(await metric("realtime_joins_total")).toBe(joinsBefore + 1);

    await serverPublish("page:strict", 3);
    await eventually(() => seen.length === 1);
    await sleep(100);
    expect(seen).toEqual(["3"]);

    await view.unmount();
    await eventually(async () => (await count("page:strict")) === 0);
  });

  it("moves to a new room when the name changes, and waits on a null name", async () => {
    const client = makeClient();
    const seen: string[] = [];
    const view = await mount(
      h(RealtimeProvider, { client }, h(Page, { id: "first", seen })),
    );
    await eventually(async () => (await count("page:first")) === 1);

    await view.render(h(RealtimeProvider, { client }, h(Page, { id: "second", seen })));
    await eventually(async () => (await count("page:second")) === 1);
    await eventually(async () => (await count("page:first")) === 0);

    function Waiting() {
      const room = useRealtimeRoom(null);
      return h("p", { id: "out" }, room === null ? "none" : "room");
    }
    await view.render(h(RealtimeProvider, { client }, h(Waiting)));
    expect(out(view.container)).toBe("none");
    await eventually(async () => (await count("page:second")) === 0);
  });

  it("runs the latest handler without resubscribing", async () => {
    const client = makeClient();
    const seen: string[] = [];
    const view = await mount(
      h(RealtimeProvider, { client }, h(Page, { id: "latest", label: "x", seen })),
    );
    await eventually(() => out(view.container) === "open/joined/0");
    await view.render(
      h(RealtimeProvider, { client }, h(Page, { id: "latest", label: "y", seen })),
    );
    await serverPublish("page:latest", 5);
    await eventually(() => seen.length === 1);
    expect(seen).toEqual(["y5"]);
    expect(await metric("realtime_joins_total")).toBeGreaterThan(0);
    expect(await count("page:latest")).toBe(1);
  });

  it("shows presence from other users and announces this user's state by value", async () => {
    const client = makeClient("me");
    function Who(props: { cursor: { x: number } }) {
      const room = useRealtimeRoom("page:who");
      const members = usePresence(room);
      usePresenceState(room, props.cursor);
      return h("p", { id: "out" }, members.map((m) => m.sub).join(","));
    }

    const { client: other } = await connectAuthed(
      node.url,
      tenant.token({ sub: "zed", grants, info: { name: "zed" } }),
    );
    await join(other, "page:who");
    const stateOf = (f: { updates: { sub: string; state?: unknown }[]; joins: { sub: string; state?: unknown }[] }, x: number) =>
      [...f.joins, ...f.updates].some(
        (m) => m.sub === "me" && (m.state as { x?: number } | undefined)?.x === x,
      );

    const view = await mount(h(RealtimeProvider, { client }, h(Who, { cursor: { x: 1 } })));
    await eventually(() => out(view.container) === "me,zed");
    await other.waitFor("presence.diff", (f) => stateOf(f, 1));

    // A new object with the same contents sends nothing; new contents replace it.
    const diffs = () => other.frames.filter((f) => f.op === "presence.diff").length;
    const before = diffs();
    await view.render(h(RealtimeProvider, { client }, h(Who, { cursor: { x: 1 } })));
    await sleep(150);
    expect(diffs()).toBe(before);
    await view.render(h(RealtimeProvider, { client }, h(Who, { cursor: { x: 2 } })));
    const updated = await other.waitFor("presence.diff", (f) => stateOf(f, 2));
    expect(updated.updates).toHaveLength(1);

    other.send({ op: "leave", id: "l", room: "page:who" });
    await eventually(() => out(view.container) === "me");
    other.close();
  });

  it("tells the app to resync after a reconnect that can't be resumed", async () => {
    const second = await startTestNode();
    try {
      let target = node.url;
      const client = makeClient("mover", () => target);
      const resyncs: string[] = [];
      function Watcher() {
        const room = useRealtimeRoom("page:resync");
        useRealtimeResync(room, (e) => resyncs.push(e.reason));
        return h("p", { id: "out" }, "x");
      }
      await mount(h(RealtimeProvider, { client }, h(Watcher)));
      await eventually(async () => (await count("page:resync")) === 1);

      target = second.url;
      await node.node.drain();
      await eventually(() => resyncs.length === 1);
      expect(resyncs).toEqual(["history_unavailable"]);
    } finally {
      await second.close();
    }
  }, 30_000);

  it("fails clearly outside a provider", async () => {
    function Orphan() {
      useRealtimeStatus();
      return null;
    }
    class Boundary extends Component<{ children?: ReactNode }, { message: string | null }> {
      state = { message: null as string | null };
      static getDerivedStateFromError(error: Error) {
        return { message: error.message };
      }
      render() {
        return this.state.message === null
          ? this.props.children
          : h("p", { id: "out" }, this.state.message);
      }
    }
    const original = console.error;
    console.error = () => {};
    try {
      const view = await mount(h(Boundary, null, h(Orphan)));
      expect(out(view.container)).toContain("needs a <RealtimeProvider>");
    } finally {
      console.error = original;
    }
  });
});

describe("react is an optional peer dependency", () => {
  const jsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../fimidx-js");
  const pkg = JSON.parse(readFileSync(path.join(jsRoot, "package.json"), "utf8"));

  it("is declared optional and never a hard dependency", () => {
    expect(pkg.peerDependencies.react).toBeTruthy();
    expect(pkg.peerDependenciesMeta.react).toEqual({ optional: true });
    expect(pkg.dependencies.react).toBeUndefined();
    expect(pkg.exports["./realtime/react"]).toBeTruthy();
  });

  it("is imported only by the react entry point", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name);
        if (statSync(file).isDirectory()) {
          if (name !== "__tests__") walk(file);
        } else if (/\.(js|d\.ts)$/.test(name) && /from ['"]react['"]/.test(readFileSync(file, "utf8"))) {
          offenders.push(path.relative(jsRoot, file));
        }
      }
    };
    walk(path.join(jsRoot, "build"));
    expect(offenders.every((f) => f.startsWith(path.join("build", "realtime", "react")))).toBe(true);
    expect(offenders.length).toBeGreaterThan(0);
  });

  it("loads every other entry point with react unavailable", () => {
    const hook = `
      import { register } from "node:module";
      register("data:text/javascript," + encodeURIComponent(
        'export async function resolve(s, c, next) { if (s === "react" || s.startsWith("react/")) throw new Error("react is not installed"); return next(s, c); }'
      ));
    `;
    const run = (specifier: string) =>
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "--import",
          `data:text/javascript,${encodeURIComponent(hook)}`,
          "-e",
          `import(${JSON.stringify(specifier)}).then(() => console.log("loaded"), (e) => { console.log("failed:" + e.message); })`,
        ],
        { cwd: jsRoot, encoding: "utf8" },
      ).trim();

    for (const specifier of ["fimidx", "fimidx/realtime", "fimidx/realtime/server"]) {
      expect(run(specifier), specifier).toBe("loaded");
    }
    expect(run("fimidx/realtime/react")).toMatch(/^failed:.*react/);
  });
});
