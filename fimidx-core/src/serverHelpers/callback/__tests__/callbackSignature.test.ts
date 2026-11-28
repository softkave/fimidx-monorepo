import { describe, expect, it } from "vitest";
import {
  generateCallbackSigningSecret,
  signCallbackRequest,
  verifyCallbackSignature,
} from "../callbackSignature.js";

describe("callbackSignature", () => {
  it("round-trips sign and verify", () => {
    const secret = generateCallbackSigningSecret();
    const timestamp = new Date().toISOString();
    const signature = signCallbackRequest({
      signingSecret: secret,
      timestamp,
      method: "POST",
      url: "https://example.com/hook",
      body: '{"ok":true}',
    });

    expect(
      verifyCallbackSignature({
        signingSecret: secret,
        timestamp,
        signature,
        method: "POST",
        url: "https://example.com/hook",
        body: '{"ok":true}',
      })
    ).toBe(true);
  });

  it("rejects tampered body", () => {
    const secret = generateCallbackSigningSecret();
    const timestamp = new Date().toISOString();
    const signature = signCallbackRequest({
      signingSecret: secret,
      timestamp,
      method: "POST",
      url: "https://example.com/hook",
      body: "a",
    });

    expect(
      verifyCallbackSignature({
        signingSecret: secret,
        timestamp,
        signature,
        method: "POST",
        url: "https://example.com/hook",
        body: "b",
      })
    ).toBe(false);
  });

  it("rejects expired timestamp", () => {
    const secret = generateCallbackSigningSecret();
    const timestamp = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const signature = signCallbackRequest({
      signingSecret: secret,
      timestamp,
      method: "GET",
      url: "https://example.com/hook",
      body: null,
    });

    expect(
      verifyCallbackSignature({
        signingSecret: secret,
        timestamp,
        signature,
        method: "GET",
        url: "https://example.com/hook",
        body: null,
      })
    ).toBe(false);
  });

  it("rejects missing signature", () => {
    expect(
      verifyCallbackSignature({
        signingSecret: "secret",
        timestamp: new Date().toISOString(),
        signature: "",
        method: "GET",
        url: "https://example.com",
      })
    ).toBe(false);
  });
});
