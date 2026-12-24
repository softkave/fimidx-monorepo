import type {MfdocEndpointOpts} from 'mfdoc-js-sdk-base';
import type {RealtimeEndpoints} from '../../endpoints/fimidxEndpoints.js';
import type {
  AddRealtimeKeyArgs,
  RealtimeKey,
} from '../../endpoints/fimidxTypes.js';
import {generateRealtimeKeyPair} from './index.js';

export type CreateRealtimeKeyArgs = Omit<AddRealtimeKeyArgs, 'publicKey'>;

export interface CreatedRealtimeKey {
  key: RealtimeKey;
  /** Store in the app's secrets; fimidx never receives it. */
  privateKey: string;
}

/**
 * Generates an Ed25519 key pair locally and registers only the public key.
 * Needs a client token with `realtime:configure`.
 */
export async function createRealtimeKey(
  fimidx: {realtime: Pick<RealtimeEndpoints, 'addRealtimeKey'>},
  args: CreateRealtimeKeyArgs,
  opts?: MfdocEndpointOpts,
): Promise<CreatedRealtimeKey> {
  const {publicKey, privateKey} = generateRealtimeKeyPair();
  const {key} = await fimidx.realtime.addRealtimeKey(
    {...args, publicKey},
    opts,
  );
  return {key, privateKey};
}
