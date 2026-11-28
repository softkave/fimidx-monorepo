import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { kCallbackSignatureMaxSkewMs } from "../../definitions/callback.js";

export function generateCallbackSigningSecret(): string {
  return randomBytes(32).toString("hex");
}

export function buildCallbackSignaturePayload(params: {
  timestamp: string;
  method: string;
  url: string;
  body?: string | null;
}): string {
  return `${params.timestamp}.${params.method}.${params.url}.${params.body ?? ""}`;
}

export function signCallbackRequest(params: {
  signingSecret: string;
  timestamp: string;
  method: string;
  url: string;
  body?: string | null;
}): string {
  const payload = buildCallbackSignaturePayload(params);
  return createHmac("sha256", params.signingSecret)
    .update(payload)
    .digest("hex");
}

export function verifyCallbackSignature(params: {
  signingSecret: string;
  timestamp: string;
  signature: string;
  method: string;
  url: string;
  body?: string | null;
  nowMs?: number;
  maxSkewMs?: number;
}): boolean {
  const {
    signingSecret,
    timestamp,
    signature,
    method,
    url,
    body,
    nowMs = Date.now(),
    maxSkewMs = kCallbackSignatureMaxSkewMs,
  } = params;

  if (!timestamp || !signature || !signingSecret) {
    return false;
  }

  const tsMs = Date.parse(timestamp);
  if (Number.isNaN(tsMs)) {
    return false;
  }
  if (Math.abs(nowMs - tsMs) > maxSkewMs) {
    return false;
  }

  const expected = signCallbackRequest({
    signingSecret,
    timestamp,
    method,
    url,
    body,
  });

  try {
    const a = Buffer.from(expected, "hex");
    const b = Buffer.from(signature, "hex");
    if (a.length !== b.length) {
      return false;
    }
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
