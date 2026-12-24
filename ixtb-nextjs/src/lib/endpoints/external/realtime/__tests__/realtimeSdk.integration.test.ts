import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { FimidxEndpoints } from "fimidx";
import {
  createRealtimeKey,
  getRealtimePublicKey,
} from "fimidx/realtime/server";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { encodeClientTokenJWT } from "fimidx-core/serverHelpers/clientToken/encodeClientTokenJWT";
import { NextRequest } from "next/server";
import type { IRouteContext } from "@/src/lib/serverHelpers/wrapRoute.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as kick from "@/src/app/api/realtime/kick/route";
import * as keys from "@/src/app/api/realtime/keys/route";
import * as fetchKeys from "@/src/app/api/realtime/keys/fetch/route";
import * as updateKey from "@/src/app/api/realtime/keys/update/route";
import * as publish from "@/src/app/api/realtime/publish/route";
import * as revoke from "@/src/app/api/realtime/revoke/route";
import * as fetchRooms from "@/src/app/api/realtime/rooms/fetch/route";
import * as rules from "@/src/app/api/realtime/rules/route";
import * as fetchRules from "@/src/app/api/realtime/rules/fetch/route";
import * as updateRule from "@/src/app/api/realtime/rules/update/route";
import { publicKey, seedRealtimeTestOrg } from "./realtimeEndpointTestUtils";

type RouteModule = Partial<
  Record<
    "POST" | "DELETE",
    (req: NextRequest, ctx: IRouteContext) => Promise<void | Response>
  >
>;

const routes: Record<string, RouteModule> = {
  "/api/realtime/keys": keys,
  "/api/realtime/keys/fetch": fetchKeys,
  "/api/realtime/keys/update": updateKey,
  "/api/realtime/rules": rules,
  "/api/realtime/rules/fetch": fetchRules,
  "/api/realtime/rules/update": updateRule,
  "/api/realtime/publish": publish,
  "/api/realtime/rooms/fetch": fetchRooms,
  "/api/realtime/kick": kick,
  "/api/realtime/revoke": revoke,
};

/** Serves the real route handlers over HTTP, as `next start` would. */
function serveRoutes() {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const handler = routes[url.pathname]?.[req.method as "POST" | "DELETE"];
    if (!handler) {
      res.writeHead(404).end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const response = (await handler(
      new NextRequest(url, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: Buffer.concat(chunks),
      }),
      { params: Promise.resolve({}) },
    )) as Response;
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
}

async function jwtFor(
  clientToken: { id: string; groupId: string },
  projectId: string,
) {
  const { token } = await encodeClientTokenJWT({
    id: clientToken.id,
    groupId: clientToken.groupId,
    projectId,
    args: { id: clientToken.id },
  });
  return token;
}

async function sdkFor(
  clientToken: { id: string; groupId: string },
  projectId: string,
  baseURL: string,
) {
  return new FimidxEndpoints({
    authToken: await jwtFor(clientToken, projectId),
    serverURL: baseURL,
  });
}

const pExecFile = promisify(execFile);
const cliPath = fileURLToPath(
  new URL("../../../../../../../fimidx-js/build/cli.js", import.meta.url),
);

describe("generated realtime SDK against the route handlers", () => {
  let server: Server;
  let baseURL: string;
  let projectA: string;
  let projectB: string;
  let admin: FimidxEndpoints;
  let reader: FimidxEndpoints;

  let org: Awaited<ReturnType<typeof seedRealtimeTestOrg>>;

  beforeAll(async () => {
    org = await seedRealtimeTestOrg();
    ({ projectA, projectB } = org);
    server = serveRoutes();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const { realtime } = kFimidxPermissions;
    admin = await sdkFor(
      await org.token([
        realtime.configure,
        realtime.publish,
        realtime.read,
        realtime.kick,
      ]),
      projectA,
      baseURL,
    );
    reader = await sdkFor(await org.token([realtime.read]), projectA, baseURL);
  });

  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
  });

  it("covers keys, rules and server actions", async () => {
    const sdk = admin.realtime;
    const { key } = await sdk.addRealtimeKey({
      projectId: projectA,
      name: "sdk",
      publicKey: publicKey(),
      allowedOrigins: ["https://app.example.com"],
    });
    expect(key).toMatchObject({ projectId: projectA, status: "active" });
    expect(typeof key.createdAt).toBe("string");
    expect(
      (await sdk.getRealtimeKeys({ projectId: projectA })).keys.map(
        (k) => k.id,
      ),
    ).toEqual([key.id]);
    const { key: disabled } = await sdk.updateRealtimeKey({
      projectId: projectA,
      keyId: key.id,
      update: { status: "disabled" },
    });
    expect(disabled.status).toBe("disabled");

    const { rule } = await sdk.addRealtimeRule({
      projectId: projectA,
      pattern: "doc:*",
      history: { maxLength: 50, retentionSec: 600 },
    });
    expect(rule).toMatchObject({ pattern: "doc:*", yjsMode: "none" });
    const { rule: updated } = await sdk.updateRealtimeRule({
      projectId: projectA,
      ruleId: rule.id,
      update: { maxPayloadBytes: 64 },
    });
    expect(updated.maxPayloadBytes).toBe(64);
    expect(
      (await sdk.getRealtimeRules({ projectId: projectA })).rules,
    ).toHaveLength(1);

    const { results } = await sdk.publish({
      projectId: projectA,
      messages: [
        { room: "doc:1", event: "server.saved", data: { v: 1 }, id: "m1" },
        { room: "doc:1", event: "big", data: "x".repeat(100) },
      ],
    });
    expect(results[0]).toMatchObject({ status: "published", seq: "1" });
    expect(results[1]).toMatchObject({
      status: "error",
      error: { code: "payload_too_large" },
    });

    expect(await sdk.getRooms({ projectId: projectA })).toEqual({
      rooms: [],
      cursor: null,
    });
    await sdk.kick({ projectId: projectA, sub: "someone", code: 4501 });
    await sdk.revoke({ projectId: projectA, sub: "someone" });

    await sdk.deleteRealtimeRule({ projectId: projectA, ruleId: rule.id });
    await sdk.deleteRealtimeKey({ projectId: projectA, keyId: key.id });
    expect((await sdk.getRealtimeKeys({ projectId: projectA })).keys).toEqual(
      [],
    );
  });

  it("createRealtimeKey registers only the public key", async () => {
    const { key, privateKey } = await createRealtimeKey(admin, {
      projectId: projectA,
      name: "sdk-created",
    });
    const { keys } = await admin.realtime.getRealtimeKeys({
      projectId: projectA,
    });
    const stored = keys.find((k) => k.id === key.id);
    expect(stored?.publicKey).toBe(getRealtimePublicKey(privateKey));
    expect(JSON.stringify(keys)).not.toContain(privateKey);
    await admin.realtime.deleteRealtimeKey({
      projectId: projectA,
      keyId: key.id,
    });
  });

  it("manages keys with the fimidx CLI", async () => {
    const env = {
      ...process.env,
      FIMIDX_CLIENT_TOKEN: await jwtFor(
        await org.token([kFimidxPermissions.realtime.configure]),
        projectA,
      ),
      FIMIDX_PROJECT_ID: projectA,
      FIMIDX_SERVER_URL: baseURL,
    };
    const cli = (...args: string[]) =>
      pExecFile(process.execPath, [cliPath, "realtime", "keys", ...args], {
        env,
      });
    const dir = await mkdtemp(path.join(tmpdir(), "fimidx-keys-cli-"));
    try {
      const envFile = path.join(dir, ".env.local");
      await writeFile(envFile, 'OTHER="kept"\nFIMIDX_REALTIME_KID="old"\n');
      const created = await cli("create", "--name", "cli", "--env-file", envFile);
      const written = await readFile(envFile, "utf-8");
      const kid = written.match(/^FIMIDX_REALTIME_KID="(.+)"$/m)?.[1];
      const privateKey = written.match(
        /^FIMIDX_REALTIME_PRIVATE_KEY="(.+)"$/m,
      )?.[1];
      expect(written).toContain('OTHER="kept"');
      expect(written).not.toContain('"old"');
      expect(created.stdout).not.toContain(privateKey);
      expect((await stat(envFile)).mode & 0o777).toBe(0o600);

      const { keys } = await admin.realtime.getRealtimeKeys({
        projectId: projectA,
      });
      const stored = keys.find((k) => k.kid === kid);
      expect(stored).toMatchObject({ name: "cli", status: "active" });
      expect(stored?.publicKey).toBe(getRealtimePublicKey(privateKey!));

      expect((await cli("list")).stdout).toContain(`${kid}  active`);
      await expect(cli("delete", kid!)).rejects.toMatchObject({
        stderr: expect.stringContaining("is active"),
      });
      expect((await cli("disable", kid!)).stdout).toContain("disabled");
      expect((await cli("delete", stored!.id)).stdout).toContain(
        `Deleted key ${kid}`,
      );
      expect(
        (
          await admin.realtime.getRealtimeKeys({ projectId: projectA })
        ).keys.some((k) => k.kid === kid),
      ).toBe(false);

      const printed = await cli("create", "--name", "printed");
      expect(printed.stdout).toMatch(
        /^FIMIDX_REALTIME_KID=\S+\nFIMIDX_REALTIME_PRIVATE_KEY=\S+\n$/,
      );
      await expect(cli("list", "--project-id", projectB)).rejects.toMatchObject(
        { code: 1 },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("surfaces HTTP errors from the API", async () => {
    await expect(
      reader.realtime.publish({
        projectId: projectA,
        messages: [{ room: "doc:1", event: "x" }],
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      reader.realtime.getRooms({ projectId: projectB }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await reader.realtime.getRooms({ projectId: projectA })).toEqual({
      rooms: [],
      cursor: null,
    });
  });
});
