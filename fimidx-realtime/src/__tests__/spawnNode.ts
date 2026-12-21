import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))
      );
    });
  });
}

/**
 * Runs the compiled node (`build/index.js`) as a separate OS process with
 * this run's Mongo DB and Redis prefix. Requires `pnpm compile` first.
 */
export async function spawnRealtimeNode(env: NodeJS.ProcessEnv = {}) {
  const port = await freePort();
  const adminPort = await freePort();
  const child: ChildProcess = spawn(process.execPath, ["build/index.js"], {
    cwd: packageRoot,
    env: {
      ...process.env,
      REALTIME_HOST: "127.0.0.1",
      REALTIME_PORT: String(port),
      REALTIME_ADMIN_PORT: String(adminPort),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (d) => (output += d));
  child.stderr?.on("data", (d) => (output += d));

  const adminUrl = `http://127.0.0.1:${adminPort}`;
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`Realtime node exited early:\n${output}`);
    }

    try {
      const res = await fetch(`${adminUrl}/readyz`);
      if (res.status === 200) break;
    } catch {
      // not listening yet
    }

    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error(`Realtime node not ready:\n${output}`);
    }

    await new Promise((r) => setTimeout(r, 100));
  }

  return {
    url: `ws://127.0.0.1:${port}`,
    adminUrl,
    child,
    output: () => output,
    async stop(signal: NodeJS.Signals = "SIGTERM") {
      if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
      const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
      child.kill(signal);
      return exited;
    },
  };
}
