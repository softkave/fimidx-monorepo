import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { kRealtimeProtocol } from "fimidx-core/definitions/realtime";
import { publishToRoom } from "fimidx-core/realtime/publish";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import { seedTenant } from "./helpers.js";
import { spawnRealtimeNode } from "./spawnNode.js";

/**
 * Capacity measurement for one node. Skipped unless REALTIME_LOAD=1:
 *
 *   REALTIME_LOAD=1 REALTIME_LOAD_SIZES=1000,5000 pnpm test src/__tests__/load.test.ts
 *
 * Writes a Markdown row per size to REALTIME_LOAD_OUT when set. The load
 * generator shares the machine with the node, so figures are conservative.
 */
const enabled = process.env.REALTIME_LOAD === "1";
const sizes = (process.env.REALTIME_LOAD_SIZES ?? "1000,5000")
  .split(",")
  .map((v) => Number(v.trim()))
  .filter(Boolean);
const durationSec = Number(process.env.REALTIME_LOAD_SECONDS ?? 10);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.timeOrigin + performance.now();

function percentile(sorted: number[], p: number) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

function cpuSeconds(pid: number) {
  // [[dd-]hh:]mm:ss.ss
  const raw = execFileSync("ps", ["-o", "time=", "-p", String(pid)]).toString().trim();
  const [clock, days] = raw.split("-").reverse() as [string, string | undefined];
  const parts = clock.split(":").map(Number);
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return seconds + (days ? Number(days) * 86_400 : 0);
}

async function metricValue(adminUrl: string, name: string) {
  const text = await (await fetch(`${adminUrl}/metrics`)).text();
  const line = text.split("\n").find((l) => l.startsWith(`${name} `));
  return line ? Number(line.slice(name.length + 1)) : NaN;
}

describe.skipIf(!enabled)("realtime node capacity", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
  });

  afterAll(async () => {
    await redis?.close();
  });

  for (const size of sizes) {
    it(`fans one room out to ${size} connections`, async () => {
      const history = { maxLength: 100, retentionSec: 600 };
      const tenant = await seedTenant({
        redis,
        rules: [{ pattern: "doc:*", clientPublish: true, history }],
      });
      const node = await spawnRealtimeNode({
        REALTIME_MAX_UNAUTHENTICATED_PER_NODE: "5000",
        REALTIME_MAX_UNAUTHENTICATED_PER_IP: "5000",
        REALTIME_UPGRADES_PER_IP_PER_10S: "1000000",
        REALTIME_MAX_CONNECTIONS_PER_NODE: String(size + 100),
        REALTIME_MAX_CONNECTIONS_PER_USER: "1000",
        REALTIME_MAX_CONNECTIONS_PER_PROJECT: String(size + 100),
        REALTIME_PROJECT_MESSAGES_PER_SEC: "100000",
        REALTIME_PROJECT_BYTES_PER_SEC: String(1024 * 1024 * 1024),
      });
      const pid = node.child.pid!;
      const sockets: WebSocket[] = [];
      try {
        const rssIdle = await metricValue(node.adminUrl, "realtime_process_rss_bytes");

        // Connect in waves; each socket authenticates and joins one room.
        let joined = 0;
        let delivered = 0;
        const latencies: number[] = [];
        const sampled = 200;
        const connectStart = Date.now();
        const open = (i: number) =>
          new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(node.url, [kRealtimeProtocol]);
            sockets.push(ws);
            const sample = i < sampled;
            ws.on("open", () =>
              ws.send(
                JSON.stringify({
                  op: "auth",
                  token: tenant.token({
                    sub: `user-${Math.floor(i / 50)}`,
                    grants: [{ room: "doc:*", ops: ["subscribe"] }],
                  }),
                })
              )
            );
            ws.on("message", (data) => {
              const text = data.toString();
              if (text.startsWith('{"op":"message"')) {
                delivered++;
                if (sample) {
                  const frame = JSON.parse(text) as { data: { t: number } };
                  latencies.push(now() - frame.data.t);
                }
              } else if (text.startsWith('{"op":"authenticated"')) {
                ws.send(JSON.stringify({ op: "join", id: "j", room: "doc:load" }));
              } else if (text.startsWith('{"op":"joined"')) {
                joined++;
                resolve();
              } else if (text.startsWith('{"op":"error"')) {
                reject(new Error(text));
              }
            });
            ws.on("error", reject);
            ws.on("close", (code) => {
              if (joined < size) reject(new Error(`closed early: ${code}`));
            });
          });
        const wave = 200;
        for (let start = 0; start < size; start += wave) {
          await Promise.all(
            Array.from({ length: Math.min(wave, size - start) }, (_, i) => open(start + i))
          );
        }

        const connectSeconds = (Date.now() - connectStart) / 1000;
        expect(await metricValue(node.adminUrl, "realtime_connections")).toBe(size);
        await sleep(1_000);
        const rssConnected = await metricValue(node.adminUrl, "realtime_process_rss_bytes");

        // Steady fan-out: about 50k deliveries a second unless REALTIME_LOAD_RATE says otherwise.
        const perSecond =
          Number(process.env.REALTIME_LOAD_RATE) ||
          Math.max(5, Math.min(50, Math.floor(50_000 / size)));
        const total = perSecond * durationSec;
        const cpuBefore = cpuSeconds(pid);
        const startedAt = Date.now();
        delivered = 0;
        latencies.length = 0;
        let sent = 0;
        const loopStart = Date.now();
        while (sent < total) {
          // Publish what is due so far, whatever the tick rate.
          const due = Math.min(total, Math.floor(((Date.now() - loopStart) / 1000) * perSecond) + 1);
          while (sent < due) {
            sent++;
            await publishToRoom(redis, {
              projectId: tenant.project.projectId,
              room: "doc:load",
              event: "tick",
              data: { t: now(), n: sent, pad: "x".repeat(100) },
              from: { server: true },
              history,
            });
          }
          await sleep(20);
        }

        const expected = total * size;
        const deadline = Date.now() + 30_000;
        while (delivered < expected && Date.now() < deadline) await sleep(50);
        const elapsedSec = (Date.now() - startedAt) / 1000;
        const cpuSec = cpuSeconds(pid) - cpuBefore;
        latencies.sort((a, b) => a - b);

        const row = {
          size,
          perSecond,
          delivered: `${delivered}/${expected}`,
          deliveriesPerSec: Math.round(delivered / elapsedSec),
          p50: Math.round(percentile(latencies, 50)),
          p99: Math.round(percentile(latencies, 99)),
          lagMs: Math.round((await metricValue(node.adminUrl, "realtime_event_loop_lag_seconds")) * 1000),
          rssIdleMb: Math.round(rssIdle / 1e6),
          rssConnectedMb: Math.round(rssConnected / 1e6),
          kbPerConn: Math.round((rssConnected - rssIdle) / size / 1024),
          rssEndMb: Math.round(
            (await metricValue(node.adminUrl, "realtime_process_rss_bytes")) / 1e6
          ),
          cpuPct: Math.round((cpuSec / elapsedSec) * 100),
          connectSeconds: Math.round(connectSeconds),
        };
        const line =
          `| ${row.size} | ${row.perSecond}/s | ${row.delivered} | ${row.deliveriesPerSec} | ` +
          `${row.p50} / ${row.p99} ms | ${row.lagMs} ms | ${row.kbPerConn} KB | ` +
          `${row.rssConnectedMb} -> ${row.rssEndMb} MB | ${row.cpuPct}% | ${row.connectSeconds}s |`;
        console.log(`LOAD ${line}`);
        if (process.env.REALTIME_LOAD_OUT) appendFileSync(process.env.REALTIME_LOAD_OUT, `${line}\n`);

        expect(delivered).toBe(expected);
        expect(node.output()).not.toMatch(/error/i);
      } finally {
        for (const ws of sockets) ws.terminate();
        await node.stop("SIGKILL");
      }
    }, 300_000);
  }
});
