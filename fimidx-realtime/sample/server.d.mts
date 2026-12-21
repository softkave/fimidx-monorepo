import type { Server } from "node:http";
import type { RealtimeSigningKey } from "fimidx/realtime/server";

export function createSampleServer(
  options: RealtimeSigningKey & { realtimeUrl: string }
): Server;
