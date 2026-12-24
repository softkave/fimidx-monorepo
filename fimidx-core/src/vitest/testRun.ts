import { randomBytes } from "crypto";
import { envVars } from "../definitions/coreConfig.js";

/**
 * Test-run isolation for suites that share Mongo and Redis with other
 * checkouts, worktrees and concurrent runs.
 *
 * `prepareTestRunEnv()` runs once in a vitest config (main process). It picks a
 * run ID and derives run-owned resource names. Destructive setup and teardown
 * must call the `assert*` guards first and only touch those names.
 */

export const kTestRunEnvVars = {
  runId: "FIMIDX_TEST_RUN_ID",
  /** The exact Mongo DB this run may drop. */
  ownedMongoDbName: "FIMIDX_TEST_OWNED_MONGO_DB_NAME",
  /** Extra comma-separated hostnames allowed for destructive cleanup. */
  approvedHosts: "FIMIDX_TEST_APPROVED_HOSTS",
} as const;

const kDefaultApprovedHostPatterns = [
  /^localhost$/,
  /^127\.0\.0\.1$/,
  /^\[?::1\]?$/,
  /\.mongo\.test$/,
  /\.test$/,
];

const kRunIdPattern = /^[a-z0-9]{6,32}$/;

export function makeTestRunId() {
  return randomBytes(6).toString("hex");
}

export interface PrepareTestRunEnvOptions {
  /**
   * When true, append the run ID to MONGO_DB_NAME so this run owns a fresh
   * database. Leave false for suites that talk to a separately started server
   * that reads the configured database name (e.g. ixtb-nextjs api-e2e).
   */
  isolateMongoDb: boolean;
  env?: NodeJS.ProcessEnv;
}

/**
 * Computes run-scoped env overrides and applies them to `env` (defaults to
 * `process.env`) so global setup in the same process sees them. Returns the
 * overrides for vitest's `test.env`.
 */
export function prepareTestRunEnv(
  options: PrepareTestRunEnvOptions
): Record<string, string> {
  const env = options.env ?? process.env;
  const runId = env[kTestRunEnvVars.runId] || makeTestRunId();
  const baseDbName = env[envVars.MONGO_DB_NAME];
  const overrides: Record<string, string> = {
    [kTestRunEnvVars.runId]: runId,
    [envVars.REDIS_KEY_PREFIX]: `test:${runId}:`,
  };

  if (baseDbName) {
    const dbName =
      options.isolateMongoDb && !baseDbName.endsWith(`-${runId}`)
        ? `${baseDbName}-${runId}`
        : baseDbName;
    overrides[envVars.MONGO_DB_NAME] = dbName;
    overrides[kTestRunEnvVars.ownedMongoDbName] = dbName;
  }

  Object.assign(env, overrides);
  return overrides;
}

export class UnsafeTestCleanupError extends Error {
  constructor(reason: string) {
    super(`Refusing destructive test cleanup: ${reason}`);
    this.name = "UnsafeTestCleanupError";
  }
}

function getApprovedHostPatterns(env: NodeJS.ProcessEnv) {
  const extra = (env[kTestRunEnvVars.approvedHosts] ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean)
    .map(
      (host) => new RegExp(`^${host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)
    );
  return [...kDefaultApprovedHostPatterns, ...extra];
}

/** Extracts hostnames from mongodb:// and redis:// style URIs. */
export function getUriHosts(uri: string): string[] {
  const match = uri.match(/^[a-z+]+:\/\/(?:[^@/]*@)?([^/?#]+)/i);
  if (!match) {
    return [];
  }

  return match[1].split(",").map((hostPort) => {
    const host = hostPort.startsWith("[")
      ? hostPort.slice(0, hostPort.indexOf("]") + 1)
      : hostPort.split(":")[0];
    return host.toLowerCase();
  });
}

export function assertTestMode(env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_ENV !== "test") {
    throw new UnsafeTestCleanupError(
      `NODE_ENV is "${env.NODE_ENV ?? ""}", expected "test"`
    );
  }

  const runId = env[kTestRunEnvVars.runId];
  if (!runId || !kRunIdPattern.test(runId)) {
    throw new UnsafeTestCleanupError(
      `${kTestRunEnvVars.runId} is missing or malformed`
    );
  }

  return runId;
}

export function assertApprovedHosts(
  uri: string | undefined,
  label: string,
  env: NodeJS.ProcessEnv = process.env
) {
  if (!uri) {
    throw new UnsafeTestCleanupError(`${label} URI is not set`);
  }

  const hosts = getUriHosts(uri);
  const patterns = getApprovedHostPatterns(env);
  if (hosts.length === 0) {
    throw new UnsafeTestCleanupError(`${label} URI has no hosts`);
  }

  for (const host of hosts) {
    if (!patterns.some((pattern) => pattern.test(host))) {
      throw new UnsafeTestCleanupError(
        `${label} host "${host}" is not an approved test host`
      );
    }
  }
}

/**
 * Returns the Mongo DB name this run may drop, after checking test mode,
 * approved hosts and that the connected DB is exactly the run-owned one.
 */
export function assertRunOwnedMongoDb(
  connectedDbName: string,
  env: NodeJS.ProcessEnv = process.env
) {
  assertTestMode(env);
  assertApprovedHosts(env[envVars.MONGO_URI], "Mongo", env);
  const owned = env[kTestRunEnvVars.ownedMongoDbName];
  if (!owned) {
    throw new UnsafeTestCleanupError(
      `${kTestRunEnvVars.ownedMongoDbName} is not set; call prepareTestRunEnv() in the vitest config`
    );
  }

  if (connectedDbName !== owned) {
    throw new UnsafeTestCleanupError(
      `connected Mongo DB "${connectedDbName}" is not the run-owned DB "${owned}"`
    );
  }

  if (!/test/i.test(owned)) {
    throw new UnsafeTestCleanupError(
      `Mongo DB "${owned}" does not look like a test database`
    );
  }

  return owned;
}

/** Returns the run-owned Redis key prefix after checking test mode and host. */
export function assertRunOwnedRedisPrefix(
  env: NodeJS.ProcessEnv = process.env
) {
  const runId = assertTestMode(env);
  assertApprovedHosts(env[envVars.REDIS_URL], "Redis", env);
  const prefix = env[envVars.REDIS_KEY_PREFIX];
  const expected = `test:${runId}:`;
  if (prefix !== expected) {
    throw new UnsafeTestCleanupError(
      `Redis key prefix "${prefix ?? ""}" is not the run-owned prefix "${expected}"`
    );
  }

  return prefix;
}
