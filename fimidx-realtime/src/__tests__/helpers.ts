import WebSocket from "ws";
import { kRealtimeProtocol, type IRealtimeRule, type IRealtimeTokenClaims } from "fimidx-core/definitions/realtime";
import type { RealtimeServerFrame } from "fimidx-core/definitions/realtimeProtocol";
import type { AddRealtimeRuleArgs } from "fimidx-core/serverHelpers/realtime/realtimeRules";
import {
  makeRealtimeTestClaims,
  makeRealtimeTestProject,
  seedRealtimePolicy,
  signRealtimeTestToken,
  type RealtimeTestKeyPair,
} from "fimidx-core/vitest/realtime";
import type { RealtimeNodeConfig } from "../config.js";
import { createRealtimeNode } from "../createNode.js";
import { silentLogger } from "../logger.js";

export type TestNode = Awaited<ReturnType<typeof startTestNode>>;

export async function startTestNode(
  config: Partial<RealtimeNodeConfig> = {},
  env: Record<string, string> = {}
) {
  const created = await createRealtimeNode({
    env: {
      ...process.env,
      ...env,
      REALTIME_HOST: "127.0.0.1",
      REALTIME_PORT: "0",
      REALTIME_ADMIN_PORT: "0",
    },
    config,
    logger: silentLogger,
  });
  await created.node.start();
  return {
    ...created,
    url: `ws://127.0.0.1:${created.node.port}`,
    adminUrl: `http://127.0.0.1:${created.node.adminPort}`,
  };
}

export interface TestClient {
  ws: WebSocket;
  frames: RealtimeServerFrame[];
  send(frame: unknown): void;
  waitFor<T extends RealtimeServerFrame["op"]>(
    op: T,
    predicate?: (frame: Extract<RealtimeServerFrame, { op: T }>) => boolean,
    timeoutMs?: number
  ): Promise<Extract<RealtimeServerFrame, { op: T }>>;
  /** The `ack` or `error` answering request `id`. */
  waitForReply(
    id: string,
    timeoutMs?: number
  ): Promise<Extract<RealtimeServerFrame, { op: "ack" | "error" }>>;
  closed: Promise<{ code: number; reason: string }>;
  close(): void;
}

export function connect(
  url: string,
  options: {
    origin?: string;
    protocols?: string[];
    query?: Record<string, string>;
  } = {}
): Promise<TestClient> {
  const target = new URL(url);
  for (const [k, v] of Object.entries(options.query ?? {})) target.searchParams.set(k, v);
  const ws = new WebSocket(target, options.protocols ?? [kRealtimeProtocol], {
    ...(options.origin ? { origin: options.origin } : {}),
  });
  const frames: RealtimeServerFrame[] = [];
  const listeners = new Set<() => void>();
  ws.on("message", (data, isBinary) => {
    if (!isBinary) frames.push(JSON.parse(data.toString()));
    for (const listener of listeners) listener();
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.on("close", (code, reason) => {
      resolve({ code, reason: reason.toString() });
      for (const listener of listeners) listener();
    });
  });

  const client: TestClient = {
    ws,
    frames,
    send(frame) {
      ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
    },
    waitFor(op, predicate, timeoutMs = 5_000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const index = frames.findIndex(
            (f) => f.op === op && (!predicate || predicate(f as never))
          );
          if (index >= 0) {
            listeners.delete(check);
            clearTimeout(timer);
            resolve(frames.splice(index, 1)[0] as never);
          } else if (ws.readyState === WebSocket.CLOSED) {
            listeners.delete(check);
            clearTimeout(timer);
            reject(new Error(`Closed while waiting for ${op}; got ${JSON.stringify(frames)}`));
          }
        };
        const timer = setTimeout(() => {
          listeners.delete(check);
          reject(new Error(`Timed out waiting for ${op}; got ${JSON.stringify(frames)}`));
        }, timeoutMs);
        listeners.add(check);
        check();
      });
    },
    waitForReply(id, timeoutMs = 5_000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const index = frames.findIndex(
            (f) => (f.op === "ack" || f.op === "error") && f.id === id
          );
          if (index >= 0) {
            listeners.delete(check);
            clearTimeout(timer);
            resolve(frames.splice(index, 1)[0] as never);
          } else if (ws.readyState === WebSocket.CLOSED) {
            listeners.delete(check);
            clearTimeout(timer);
            reject(new Error(`Closed while waiting for reply ${id}; got ${JSON.stringify(frames)}`));
          }
        };
        const timer = setTimeout(() => {
          listeners.delete(check);
          reject(new Error(`Timed out waiting for reply ${id}; got ${JSON.stringify(frames)}`));
        }, timeoutMs);
        listeners.add(check);
        check();
      });
    },
    closed,
    close() {
      ws.close();
    },
  };

  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve(client));
    ws.once("unexpected-response", (_req, res) =>
      reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { statusCode: res.statusCode }))
    );
    ws.once("error", reject);
  });
}

export interface TestTenant {
  project: ReturnType<typeof makeRealtimeTestProject>;
  kid: string;
  keyPair: RealtimeTestKeyPair;
  /** The seeded rules; `webhookSecret` is present when a rule has a URL. */
  rules: IRealtimeRule[];
  token(overrides?: Partial<IRealtimeTokenClaims>): string;
  claims(overrides?: Partial<IRealtimeTokenClaims>): IRealtimeTokenClaims;
}

export async function seedTenant(params: {
  rules?: AddRealtimeRuleArgs[];
  allowedOrigins?: string[];
  allowNoOrigin?: boolean;
  /** Redis context for invalidation publishes (defaults to shared client). */
  redis?: Parameters<typeof seedRealtimePolicy>[0]["redis"];
} = {}): Promise<TestTenant> {
  const project = makeRealtimeTestProject();
  const { key, keyPair, rules } = await seedRealtimePolicy({
    project,
    rules: params.rules ?? [
      { pattern: "doc:*", clientPublish: true },
    ],
    allowedOrigins: params.allowedOrigins,
    allowNoOrigin: params.allowNoOrigin ?? true,
    redis: params.redis,
  });
  const claims = (overrides: Partial<IRealtimeTokenClaims> = {}) =>
    makeRealtimeTestClaims(project, {
      grants: [{ room: "doc:*", ops: ["subscribe", "publish"] }],
      ...overrides,
    });
  return {
    project,
    kid: key.kid,
    keyPair,
    rules,
    claims,
    token: (overrides) =>
      signRealtimeTestToken({ keyPair, kid: key.kid, claims: claims(overrides) }),
  };
}

export async function connectAuthed(
  url: string,
  token: string,
  options: Parameters<typeof connect>[1] = {}
) {
  const client = await connect(url, options);
  client.send({ op: "auth", token });
  const authenticated = await client.waitFor("authenticated");
  return { client, authenticated };
}

export async function join(client: TestClient, room: string, id = `j-${room}`) {
  client.send({ op: "join", id, room });
  return client.waitFor("joined", (f) => f.id === id);
}

export async function httpGet(url: string) {
  const res = await fetch(url);
  return { status: res.status, body: await res.text() };
}
