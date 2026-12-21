import { kRealtimeLimits } from "../definitions/realtime.js";
import {
  kRealtimeBinaryOps,
  kRealtimeErrorCodes,
  kRealtimeRetryableErrors,
  type RealtimeBinaryOp,
  type RealtimeClientFrame,
  realtimeClientFrameSchema,
  type RealtimeErrorCode,
  type RealtimeServerFrame,
} from "../definitions/realtimeProtocol.js";

export type RealtimeDecodeResult<T> =
  | { ok: true; frame: T }
  | {
      ok: false;
      code: RealtimeErrorCode;
      message: string;
      /** Request ID if one could be recovered, so the error can be correlated. */
      id?: string;
    };

const textDecoder = new TextDecoder("utf-8", { fatal: true });

function fail(
  code: RealtimeErrorCode,
  message: string,
  id?: string
): RealtimeDecodeResult<never> {
  return { ok: false, code, message, ...(id ? { id } : {}) };
}

/**
 * Max nesting depth of a JSON text, scanned before parsing so hostile input
 * can't drive deep recursion. Returns early once `limit` is exceeded.
 */
export function jsonDepthExceeds(text: string, limit: number) {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 92 /* \ */) i++;
      else if (c === 34 /* " */) inString = false;
      continue;
    }

    if (c === 34) inString = true;
    else if (c === 123 /* { */ || c === 91 /* [ */) {
      if (++depth > limit) return true;
    } else if (c === 125 /* } */ || c === 93 /* ] */) depth--;
  }

  return false;
}

/**
 * Decodes a client text frame. `maxBytes` is the frame cap in effect (16 KiB
 * before auth, 1 MiB after); per-room payload limits are applied later.
 */
export function decodeClientFrame(
  raw: string | ArrayBuffer | Uint8Array,
  options: { maxBytes?: number } = {}
): RealtimeDecodeResult<RealtimeClientFrame> {
  const maxBytes = options.maxBytes ?? kRealtimeLimits.maxFrameBytes;
  let text: string;
  if (typeof raw === "string") {
    if (Buffer.byteLength(raw) > maxBytes) {
      return fail(kRealtimeErrorCodes.payloadTooLarge, "Frame too large");
    }

    text = raw;
  } else {
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    if (bytes.byteLength > maxBytes) {
      return fail(kRealtimeErrorCodes.payloadTooLarge, "Frame too large");
    }

    try {
      text = textDecoder.decode(bytes);
    } catch {
      return fail(kRealtimeErrorCodes.invalidFrame, "Frame is not valid UTF-8");
    }
  }

  if (jsonDepthExceeds(text, kRealtimeLimits.maxJsonDepth)) {
    return fail(kRealtimeErrorCodes.invalidFrame, "Frame is nested too deeply");
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail(kRealtimeErrorCodes.invalidFrame, "Frame is not valid JSON");
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return fail(kRealtimeErrorCodes.invalidFrame, "Frame must be an object");
  }

  const maybeId = (value as { id?: unknown }).id;
  const id =
    typeof maybeId === "string" &&
    maybeId.length <= kRealtimeLimits.maxPublishIdLength
      ? maybeId
      : undefined;
  const parsed = realtimeClientFrameSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join(".") || "frame";
    return fail(
      kRealtimeErrorCodes.invalidFrame,
      `Invalid ${path}: ${issue?.message ?? "invalid"}`,
      id
    );
  }

  return { ok: true, frame: parsed.data };
}

export function encodeServerFrame(frame: RealtimeServerFrame) {
  return JSON.stringify(frame);
}

export function makeErrorFrame(params: {
  code: RealtimeErrorCode;
  message: string;
  id?: string;
  room?: string;
  retryAfterMs?: number;
}): Extract<RealtimeServerFrame, { op: "error" }> {
  return {
    op: "error",
    code: params.code,
    message: params.message,
    retryable: kRealtimeRetryableErrors.has(params.code),
    ...(params.id ? { id: params.id } : {}),
    ...(params.room ? { room: params.room } : {}),
    ...(params.retryAfterMs !== undefined
      ? { retryAfterMs: Math.max(0, Math.ceil(params.retryAfterMs)) }
      : {}),
  };
}

/** Serialized size of `data`, used for per-room payload limits. */
export function payloadByteLength(data: unknown) {
  if (data === undefined) return 0;
  return Buffer.byteLength(JSON.stringify(data));
}

// --- Binary frames ---

const kMaxVarintBytes = 5;
const kValidBinaryOps = new Set<number>(Object.values(kRealtimeBinaryOps));

export function encodeVarint(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError("varint out of range");
  }

  const bytes: number[] = [];
  let v = value;
  do {
    let byte = v & 0x7f;
    v = Math.floor(v / 128);
    if (v > 0) byte |= 0x80;
    bytes.push(byte);
  } while (v > 0);
  return Uint8Array.from(bytes);
}

export function decodeVarint(bytes: Uint8Array, offset: number) {
  let value = 0;
  let multiplier = 1;
  for (let i = 0; i < kMaxVarintBytes; i++) {
    const byte = bytes[offset + i];
    if (byte === undefined) return undefined;
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      // Reject non-minimal encodings so each index has one representation.
      if (i > 0 && byte === 0) return undefined;
      return value > 0xffffffff ? undefined : { value, length: i + 1 };
    }

    multiplier *= 128;
  }

  return undefined;
}

export function encodeBinaryFrame(params: {
  opcode: RealtimeBinaryOp;
  roomIndex: number;
  payload: Uint8Array;
}): Uint8Array {
  const index = encodeVarint(params.roomIndex);
  const out = new Uint8Array(1 + index.length + params.payload.byteLength);
  out[0] = params.opcode;
  out.set(index, 1);
  out.set(params.payload, 1 + index.length);
  return out;
}

/**
 * Decodes a binary frame. The returned payload is a copy so it stays valid
 * after the socket handler returns (uWS reuses its buffers).
 */
export function decodeBinaryFrame(
  raw: ArrayBuffer | Uint8Array,
  options: { maxBytes?: number } = {}
): RealtimeDecodeResult<{
  opcode: RealtimeBinaryOp;
  roomIndex: number;
  payload: Uint8Array;
}> {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.byteLength > (options.maxBytes ?? kRealtimeLimits.maxFrameBytes)) {
    return fail(kRealtimeErrorCodes.payloadTooLarge, "Frame too large");
  }

  const opcode = bytes[0];
  if (opcode === undefined || !kValidBinaryOps.has(opcode)) {
    return fail(kRealtimeErrorCodes.invalidFrame, "Unknown binary opcode");
  }

  const index = decodeVarint(bytes, 1);
  if (!index) {
    return fail(kRealtimeErrorCodes.invalidFrame, "Invalid room index");
  }

  return {
    ok: true,
    frame: {
      opcode: opcode as RealtimeBinaryOp,
      roomIndex: index.value,
      payload: bytes.slice(1 + index.length),
    },
  };
}
