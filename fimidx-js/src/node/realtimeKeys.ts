import {chmod, readFile, writeFile} from 'fs/promises';
import {kDefaultServerURL} from '../constants.js';
import {FimidxEndpoints} from '../endpoints/fimidxEndpoints.js';
import type {RealtimeKey, RealtimeKeyStatus} from '../endpoints/fimidxTypes.js';
import {createRealtimeKey} from '../realtime/server/keys.js';

export const kRealtimeKidEnvName = 'FIMIDX_REALTIME_KID';
export const kRealtimePrivateKeyEnvName = 'FIMIDX_REALTIME_PRIVATE_KEY';

export interface IRealtimeKeysCliOptions {
  clientToken: string;
  projectId: string;
  serverUrl?: string;
}

function getEndpoints(opts: IRealtimeKeysCliOptions) {
  return new FimidxEndpoints({
    authToken: opts.clientToken,
    serverURL: opts.serverUrl ?? kDefaultServerURL,
  });
}

/**
 * Sets `vars` in a dotenv file, replacing existing lines for the same names
 * and keeping everything else. The file is left readable only by its owner.
 */
export async function upsertEnvFile(
  filePath: string,
  vars: Record<string, string>,
) {
  let existing = '';
  try {
    existing = await readFile(filePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const names = new Set(Object.keys(vars));
  const kept = existing.split('\n').filter(line => {
    const name = line.match(/^\s*(?:export\s+)?([A-Za-z_][\w]*)\s*=/)?.[1];
    return !name || !names.has(name);
  });
  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  const added = Object.entries(vars).map(
    ([name, value]) => `${name}=${JSON.stringify(value)}`,
  );
  await writeFile(filePath, [...kept, ...added, ''].join('\n'), {mode: 0o600});
  await chmod(filePath, 0o600);
}

export async function createRealtimeKeyCli(
  opts: IRealtimeKeysCliOptions & {
    name: string;
    allowedOrigins?: string[];
    allowNoOrigin?: boolean;
    issuer?: string;
    envFile?: string;
  },
) {
  const created = await createRealtimeKey(getEndpoints(opts), {
    projectId: opts.projectId,
    name: opts.name,
    allowedOrigins: opts.allowedOrigins,
    allowNoOrigin: opts.allowNoOrigin,
    issuer: opts.issuer,
  });
  if (opts.envFile) {
    await upsertEnvFile(opts.envFile, {
      [kRealtimeKidEnvName]: created.key.kid,
      [kRealtimePrivateKeyEnvName]: created.privateKey,
    });
  }
  return created;
}

export async function listRealtimeKeysCli(opts: IRealtimeKeysCliOptions) {
  const {keys} = await getEndpoints(opts).realtime.getRealtimeKeys({
    projectId: opts.projectId,
  });
  return keys;
}

/** Finds a key by its ID or by its `kid`. */
export async function resolveRealtimeKey(
  opts: IRealtimeKeysCliOptions & {key: string},
): Promise<RealtimeKey> {
  const keys = await listRealtimeKeysCli(opts);
  const key = keys.find(k => k.id === opts.key || k.kid === opts.key);
  if (!key) throw new Error(`No realtime key "${opts.key}" in this project`);
  return key;
}

export async function setRealtimeKeyStatusCli(
  opts: IRealtimeKeysCliOptions & {key: string; status: RealtimeKeyStatus},
) {
  const target = await resolveRealtimeKey(opts);
  const {key} = await getEndpoints(opts).realtime.updateRealtimeKey({
    projectId: opts.projectId,
    keyId: target.id,
    update: {status: opts.status},
  });
  return key;
}

/** Refuses active keys unless `force`, so a key in use isn't removed by accident. */
export async function deleteRealtimeKeyCli(
  opts: IRealtimeKeysCliOptions & {key: string; force?: boolean},
) {
  const target = await resolveRealtimeKey(opts);
  if (target.status === 'active' && !opts.force) {
    throw new Error(
      `Key ${target.kid} is active. Disable it first, or pass --force.`,
    );
  }
  await getEndpoints(opts).realtime.deleteRealtimeKey({
    projectId: opts.projectId,
    keyId: target.id,
  });
  return target;
}

export function formatRealtimeKeys(keys: RealtimeKey[]) {
  if (!keys.length) return 'No realtime keys.';
  return keys
    .map(k => `${k.kid}  ${k.status.padEnd(8)}  ${k.name}  (id ${k.id})`)
    .join('\n');
}
