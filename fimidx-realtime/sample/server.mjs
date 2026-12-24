// Sample app: serves a chat page, the browser SDK and a token route.
// `pnpm sample:seed` once, then `pnpm dev` and `pnpm sample`.
//
// The token route trusts whatever name the page sends. A real app would
// check its own session in `authorize` instead.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRealtimeTokenRoute } from "fimidx/realtime/server";

const kNamePattern = /^[A-Za-z0-9_-]{1,32}$/;
const kRoomPattern = /^[a-z0-9-]{1,40}$/;
const kSdkFilePattern = /^[A-Za-z0-9_.-]+\.js$/;

const pageFile = fileURLToPath(new URL("./index.html", import.meta.url));
const sdkDir = dirname(createRequire(import.meta.url).resolve("fimidx/realtime"));

export function createSampleServer({ projectId, kid, privateKey, realtimeUrl }) {
  const tokenRoute = createRealtimeTokenRoute({
    key: { projectId, kid, privateKey },
    ttlSec: 300,
    authorize: (_request, body) => {
      const { name, room } = body ?? {};
      if (!kNamePattern.test(name ?? "") || !kRoomPattern.test(room ?? "")) {
        return null;
      }
      return {
        sub: `guest_${name}`,
        info: { name },
        grants: [{ room: `chat:${room}`, ops: ["subscribe", "publish"] }],
      };
    },
    onError: (error) => console.error("token route failed", error),
  });

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://sample.local");
    try {
      if (url.pathname === "/api/realtime-token") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const response = await tokenRoute(
          new Request(url, {
            method: req.method,
            headers: { "content-type": req.headers["content-type"] ?? "" },
            body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
          })
        );
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(await response.text());
        return;
      }

      if (url.pathname === "/config.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ realtimeUrl }));
        return;
      }

      const sdkFile = url.pathname.match(/^\/sdk\/(.+)$/)?.[1];
      if (sdkFile && kSdkFilePattern.test(sdkFile)) {
        const source = await readFile(join(sdkDir, sdkFile)).catch(() => null);
        if (source) {
          res.writeHead(200, { "content-type": "text/javascript" });
          res.end(source);
          return;
        }
      }

      if (url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(await readFile(pageFile));
        return;
      }

      res.writeHead(404).end();
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const env = process.env;
  for (const name of ["SAMPLE_PROJECT_ID", "SAMPLE_KID", "SAMPLE_PRIVATE_KEY"]) {
    if (!env[name]) {
      console.error(`${name} is missing; run pnpm sample:seed first.`);
      process.exit(1);
    }
  }

  const port = Number(env.SAMPLE_PORT ?? 4410);
  createSampleServer({
    projectId: env.SAMPLE_PROJECT_ID,
    kid: env.SAMPLE_KID,
    privateKey: env.SAMPLE_PRIVATE_KEY,
    realtimeUrl: env.SAMPLE_REALTIME_URL ?? "ws://127.0.0.1:4141",
  }).listen(port, "127.0.0.1", () => {
    console.log(`Sample app on http://127.0.0.1:${port}`);
  });
}
