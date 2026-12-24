import { describe, expect, it } from "vitest";
import { kRealtimeLimits } from "../../definitions/realtime.js";
import {
  kRealtimeBinaryOps,
  realtimeServerFrameSchema,
} from "../../definitions/realtimeProtocol.js";
import {
  decodeBinaryFrame,
  decodeClientFrame,
  decodeVarint,
  encodeBinaryFrame,
  encodeServerFrame,
  encodeVarint,
  jsonDepthExceeds,
  makeErrorFrame,
  payloadByteLength,
} from "../codec.js";
import {
  kRealtimeClientFrameExamples,
  kRealtimeServerFrameExamples,
} from "../protocolExamples.js";

describe("realtime v1 protocol", () => {
  it("freezes the frame examples", () => {
    expect(
      Object.fromEntries(
        Object.entries(kRealtimeClientFrameExamples).map(([op, frame]) => [
          op,
          JSON.stringify(frame),
        ])
      )
    ).toMatchSnapshot("client");
    expect(
      Object.fromEntries(
        Object.entries(kRealtimeServerFrameExamples).map(([op, frame]) => [
          op,
          encodeServerFrame(frame),
        ])
      )
    ).toMatchSnapshot("server");
  });

  it("round-trips every client example as text and bytes", () => {
    for (const example of Object.values(kRealtimeClientFrameExamples)) {
      const text = JSON.stringify(example);
      const fromText = decodeClientFrame(text);
      const fromBytes = decodeClientFrame(new TextEncoder().encode(text));
      expect(fromText).toEqual({ ok: true, frame: example });
      expect(fromBytes).toEqual(fromText);
    }
  });

  it("validates every server example", () => {
    for (const example of Object.values(kRealtimeServerFrameExamples)) {
      const decoded = realtimeServerFrameSchema.parse(
        JSON.parse(encodeServerFrame(example))
      );
      expect(decoded).toEqual(example);
    }
  });

  it("applies defaults", () => {
    const result = decodeClientFrame(
      JSON.stringify({ op: "history", id: "h", room: "a:b" })
    );
    expect(result).toEqual({
      ok: true,
      frame: { op: "history", id: "h", room: "a:b", limit: 50 },
    });
  });

  it("rejects malformed frames with correlatable errors", () => {
    const cases: [unknown, string][] = [
      ["not json", "invalid_frame"],
      ["[1,2]", "invalid_frame"],
      ["null", "invalid_frame"],
      [JSON.stringify({ op: "nope" }), "invalid_frame"],
      [JSON.stringify({ op: "join", id: "j", room: "a:*" }), "invalid_frame"],
      [JSON.stringify({ op: "join", id: "j", room: "a", extra: 1 }), "invalid_frame"],
      [
        JSON.stringify({ op: "publish", id: "p", room: "a", event: "server.x", data: 1 }),
        "invalid_frame",
      ],
      [
        JSON.stringify({ op: "publish", id: "p", room: "a", event: "fimidx.x", data: 1 }),
        "invalid_frame",
      ],
      [
        JSON.stringify({ op: "publish", id: "p id", room: "a", event: "x", data: 1 }),
        "invalid_frame",
      ],
      [JSON.stringify({ op: "history", id: "h", room: "a", limit: 1000 }), "invalid_frame"],
      [JSON.stringify({ op: "join", id: "j", room: "a", resumeFrom: { epoch: "e", seq: "01" } }), "invalid_frame"],
    ];
    for (const [raw, code] of cases) {
      const result = decodeClientFrame(raw as string);
      expect(result.ok, String(raw)).toBe(false);
      if (!result.ok) expect(result.code).toBe(code);
    }

    const withId = decodeClientFrame(
      JSON.stringify({ op: "publish", id: "p1", room: "bad room", event: "x" })
    );
    expect(withId).toMatchObject({ ok: false, id: "p1" });
  });

  it("enforces frame size, UTF-8 and depth limits", () => {
    const big = JSON.stringify({
      op: "auth",
      token: "x".repeat(kRealtimeLimits.authFrameMaxBytes),
    });
    expect(
      decodeClientFrame(big, { maxBytes: kRealtimeLimits.authFrameMaxBytes })
    ).toMatchObject({ ok: false, code: "payload_too_large" });
    expect(decodeClientFrame(big)).toMatchObject({ ok: true });

    // Multi-byte characters count as bytes, not characters.
    const emoji = JSON.stringify({ op: "auth", token: "😀".repeat(5000) });
    expect(emoji.length).toBeLessThan(16 * 1024);
    expect(
      decodeClientFrame(emoji, { maxBytes: kRealtimeLimits.authFrameMaxBytes })
    ).toMatchObject({ ok: false, code: "payload_too_large" });

    expect(decodeClientFrame(Uint8Array.from([0xff, 0xfe]))).toMatchObject({
      ok: false,
      code: "invalid_frame",
    });

    const deep = `{"op":"publish","id":"p","room":"a","event":"x","data":${"[".repeat(40)}${"]".repeat(40)}}`;
    expect(decodeClientFrame(deep)).toMatchObject({
      ok: false,
      code: "invalid_frame",
      message: "Frame is nested too deeply",
    });
    // Brackets inside strings don't count.
    expect(jsonDepthExceeds(JSON.stringify({ a: "[".repeat(100) }), 32)).toBe(false);
    expect(jsonDepthExceeds(JSON.stringify({ a: '\\"[[[[' }), 2)).toBe(false);
  });

  it("builds error frames with retryability", () => {
    expect(
      makeErrorFrame({ code: "rate_limited", message: "slow", id: "p" })
    ).toEqual({
      op: "error",
      code: "rate_limited",
      message: "slow",
      retryable: true,
      id: "p",
    });
    expect(makeErrorFrame({ code: "forbidden", message: "no" }).retryable).toBe(
      false
    );
  });

  it("measures payload bytes", () => {
    expect(payloadByteLength(undefined)).toBe(0);
    expect(payloadByteLength("é")).toBe(4);
  });
});

describe("realtime binary frames", () => {
  it("round-trips varints and rejects bad encodings", () => {
    for (const value of [0, 1, 127, 128, 300, 16_383, 16_384, 2 ** 31, 2 ** 32 - 1]) {
      const encoded = encodeVarint(value);
      expect(decodeVarint(encoded, 0)).toEqual({
        value,
        length: encoded.length,
      });
    }

    expect(() => encodeVarint(-1)).toThrow();
    expect(() => encodeVarint(2 ** 32)).toThrow();
    // Truncated, overlong and non-minimal encodings.
    expect(decodeVarint(Uint8Array.from([0x80]), 0)).toBeUndefined();
    expect(decodeVarint(Uint8Array.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x01]), 0)).toBeUndefined();
    expect(decodeVarint(Uint8Array.from([0x81, 0x00]), 0)).toBeUndefined();
  });

  it("round-trips frames and copies payloads", () => {
    // y-protocols sync step 1 shaped payload, and fimipost's type 100 save ack.
    for (const payload of [
      Uint8Array.from([0, 0, 1, 0]),
      Uint8Array.from([100, 1, 2, 3]),
      new Uint8Array(0),
    ]) {
      const frame = encodeBinaryFrame({
        opcode: kRealtimeBinaryOps.yjs,
        roomIndex: 300,
        payload,
      });
      expect(Array.from(frame.slice(0, 3))).toEqual([1, 0xac, 0x02]);
      const decoded = decodeBinaryFrame(frame);
      expect(decoded).toEqual({
        ok: true,
        frame: { opcode: 1, roomIndex: 300, payload },
      });

      // Mutating the source buffer (as uWS does on reuse) must not change
      // the decoded payload.
      if (decoded.ok && payload.length) {
        frame.fill(0);
        expect(decoded.frame.payload).toEqual(payload);
      }
    }
  });

  it("rejects unknown opcodes, bad indexes and oversized frames", () => {
    expect(decodeBinaryFrame(Uint8Array.from([9, 0]))).toMatchObject({
      ok: false,
      code: "invalid_frame",
    });
    expect(decodeBinaryFrame(new Uint8Array(0))).toMatchObject({ ok: false });
    expect(decodeBinaryFrame(Uint8Array.from([1]))).toMatchObject({
      ok: false,
      message: "Invalid room index",
    });
    expect(
      decodeBinaryFrame(new Uint8Array(11), { maxBytes: 10 })
    ).toMatchObject({ ok: false, code: "payload_too_large" });
  });
});
