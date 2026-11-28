import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';

export type CallbackHttpWorkerResult =
  | {
      ok: true;
      status: number;
      headers: Record<string, string>;
      data: unknown;
    }
  | {
      ok: false;
      error: string;
      status?: number;
      headers?: Record<string, string>;
      data?: unknown;
    };

/**
 * Run the outbound HTTP call on a worker thread so slow endpoints do not block
 * the main event loop (timers stay on the main thread).
 */
export function runCallbackHttpInWorker(params: {
  method: string;
  url: string;
  data?: string;
  headers: Record<string, string | undefined>;
  timeoutMs?: number;
}): Promise<{
  status: number;
  headers: Record<string, string>;
  data: unknown;
}> {
  const workerPath = fileURLToPath(
    new URL('./executeCallback.worker.js', import.meta.url),
  );

  const cleanHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(params.headers)) {
    if (value !== undefined) {
      cleanHeaders[key] = value;
    }
  }

  return new Promise((resolve, reject) => {
    const timeoutMs = params.timeoutMs ?? 30_000;
    let settled = false;
    const worker = new Worker(workerPath, {
      workerData: {
        method: params.method,
        url: params.url,
        data: params.data,
        headers: cleanHeaders,
        timeoutMs,
      },
    });

    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      worker.terminate().catch(() => undefined);
      fn();
    };
    const watchdog = setTimeout(() => {
      settle(() =>
        reject(new Error(`Callback request timed out after ${timeoutMs}ms`)),
      );
    }, timeoutMs);

    worker.once('message', (message: CallbackHttpWorkerResult) => {
      if (message?.ok) {
        settle(() =>
          resolve({
            status: message.status,
            headers: message.headers,
            data: message.data,
          }),
        );
        return;
      }
      const err = new Error(message?.error || 'Callback HTTP worker failed') as Error & {
        response?: {status?: number; headers?: Record<string, string>; data?: unknown};
      };
      if (message?.status !== undefined) {
        err.response = {
          status: message.status,
          headers: message.headers,
          data: message.data,
        };
      }
      settle(() => reject(err));
    });

    worker.once('error', error => {
      settle(() => reject(error));
    });

    worker.once('exit', code => {
      if (code !== 0) {
        settle(() =>
          reject(new Error(`Callback HTTP worker exited with code ${code}`)),
        );
      }
    });
  });
}
