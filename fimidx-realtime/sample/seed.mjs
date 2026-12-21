// Registers a realtime key and a `chat:*` rule for a throwaway sample
// project in the dev database, then writes the signing key to
// sample/.env.sample.local (git-ignored). Run with `pnpm sample:seed`.
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { closeMongoConnection } from "fimidx-core/db/fimidx.mongo";
import { closeSharedRedisClient } from "fimidx-core/db/fimidx.redis";
import { addRealtimeKey } from "fimidx-core/serverHelpers/realtime/realtimeKeys";
import { addRealtimeRule } from "fimidx-core/serverHelpers/realtime/realtimeRules";
import { generateRealtimeKeyPair } from "fimidx/realtime/server";
import { v7 as uuidv7 } from "uuid";

const envFile = fileURLToPath(new URL("./.env.sample.local", import.meta.url));
const port = Number(process.env.SAMPLE_PORT ?? 4410);

if (existsSync(envFile)) {
  console.log(`Already seeded. Delete ${envFile} to seed a new project.`);
  process.exit(0);
}

const id = uuidv7();
const project = {
  projectId: `sample_project_${id}`,
  groupId: `sample_group_${id}`,
  by: "sample_seed",
  byType: "user",
};
const { publicKey, privateKey } = generateRealtimeKeyPair();

try {
  const key = await addRealtimeKey({
    ...project,
    args: {
      name: "realtime sample",
      publicKey,
      allowedOrigins: [`http://127.0.0.1:${port}`, `http://localhost:${port}`],
    },
  });
  await addRealtimeRule({
    ...project,
    args: { pattern: "chat:*", clientPublish: true },
  });

  writeFileSync(
    envFile,
    [
      `SAMPLE_PROJECT_ID=${project.projectId}`,
      `SAMPLE_KID=${key.kid}`,
      `SAMPLE_PRIVATE_KEY=${privateKey}`,
      `SAMPLE_PORT=${port}`,
      `SAMPLE_REALTIME_URL=ws://127.0.0.1:${process.env.REALTIME_PORT ?? 4141}`,
      "",
    ].join("\n"),
    { mode: 0o600 }
  );
  console.log(`Seeded ${project.projectId} (kid ${key.kid}).`);
  console.log(`Wrote the signing key to ${envFile}.`);
} finally {
  await closeMongoConnection();
  await closeSharedRedisClient();
}
