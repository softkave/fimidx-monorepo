import { closeMongoConnection } from "fimidx-core/db/fimidx.mongo";
import { createRealtimeNode } from "./createNode.js";

const { node, close } = await createRealtimeNode();
await node.start();

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(JSON.stringify({ level: "info", message: "Draining", signal, nodeId: node.nodeId }));
  const force = setTimeout(() => process.exit(1), 30_000);
  force.unref();
  try {
    await close();
    await closeMongoConnection();
  } finally {
    process.exit(0);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
