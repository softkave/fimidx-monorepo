import http from "node:http";
import https from "node:https";
import net from "node:net";
import { isBlockedAddress, safeLookup, WebhookBlockedError } from "./ssrf.js";

export interface PostWebhookParams {
  url: string;
  body: string;
  headers: Record<string, string>;
  timeoutMs: number;
  /** Permit http and private addresses. For development and tests only. */
  allowPrivateHosts: boolean;
}

/**
 * POSTs a webhook body. Never follows redirects (a 3xx is a failure) and
 * refuses private destinations. Resolves with the status code; rejects on
 * network errors, timeouts and blocked destinations.
 */
export function postWebhook(params: PostWebhookParams): Promise<{ status: number }> {
  let url: URL;
  try {
    url = new URL(params.url);
  } catch {
    return Promise.reject(new WebhookBlockedError("Invalid webhook URL"));
  }

  if (
    url.protocol !== "https:" &&
    !(params.allowPrivateHosts && url.protocol === "http:")
  ) {
    return Promise.reject(new WebhookBlockedError("Webhook URL must use https"));
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!params.allowPrivateHosts && net.isIP(host) && isBlockedAddress(host)) {
    return Promise.reject(new WebhookBlockedError("Webhook host is not allowed"));
  }

  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(
      url,
      {
        method: "POST",
        agent: false,
        timeout: params.timeoutMs,
        headers: {
          ...params.headers,
          "content-length": String(Buffer.byteLength(params.body)),
        },
        ...(params.allowPrivateHosts ? {} : { lookup: safeLookup }),
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve({ status: response.statusCode ?? 0 }));
        response.on("error", reject);
      }
    );
    request.on("timeout", () => request.destroy(new Error("Webhook request timed out")));
    request.on("error", reject);
    request.end(params.body);
  });
}
