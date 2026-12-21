import { FimidxLogger } from "fimidx";
import { getClientConfig } from "../getClientConfig.js";

let instance: FimidxLogger | undefined;

/**
 * Created on first use so processes that never log remotely (realtime nodes,
 * scripts) can import core modules without the web app's public env vars.
 */
export function getFimidxLogger(): FimidxLogger {
  if (!instance) {
    const {
      fimidxProjectId,
      fimidxClientToken,
      fimidxServerUrl,
      fimidxLoggerMetadataApp,
      fimidxSymbolicationVersion,
      fimidxSymbolicationRepo,
    } = getClientConfig();
    instance = new FimidxLogger({
      projectId: fimidxProjectId,
      clientToken: fimidxClientToken,
      consoleLogOnError: true,
      logRemoteErrors: true,
      ...(fimidxServerUrl ? { serverURL: fimidxServerUrl } : {}),
      metadata: {
        app: fimidxLoggerMetadataApp,
        version: fimidxSymbolicationVersion,
        repo: fimidxSymbolicationRepo,
      },
    });
  }

  return instance;
}

export const fimidxLogger: FimidxLogger = new Proxy({} as FimidxLogger, {
  get(_target, prop) {
    const logger = getFimidxLogger();
    const value = Reflect.get(logger, prop, logger);
    return typeof value === "function" ? value.bind(logger) : value;
  },
});

/** Flush any buffered remote log entries. Call on process shutdown. */
export async function closeFimidxLogger(): Promise<void> {
  await instance?.close();
}
