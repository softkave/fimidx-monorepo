import axios from 'axios';
import {parentPort, workerData} from 'node:worker_threads';

const {method, url, data, headers, timeoutMs} = workerData;

async function main() {
  try {
    const response = await axios({
      method,
      url,
      data,
      headers,
      timeout: timeoutMs,
      validateStatus: () => true,
    });

    const responseHeaders = Object.fromEntries(
      Object.entries(response.headers).map(([key, value]) => [
        key,
        String(value),
      ]),
    );

    if (response.status >= 400) {
      parentPort?.postMessage({
        ok: false,
        error: `Request failed with status code ${response.status}`,
        status: response.status,
        headers: responseHeaders,
        data: response.data,
      });
      return;
    }

    parentPort?.postMessage({
      ok: true,
      status: response.status,
      headers: responseHeaders,
      data: response.data,
    });
  } catch (error) {
    parentPort?.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

main();
