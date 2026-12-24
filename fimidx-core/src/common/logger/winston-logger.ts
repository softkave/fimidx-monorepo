import { FimidxWinstonTransport } from "fimidx-winston-transport";
import { compact } from "lodash-es";
import winston from "winston";
import { fimidxLogger } from "./fimidx-logger.js";

// Read directly so importing this module doesn't require the other public
// logger vars unless remote logging is on.
const fimidxLoggerEnabled =
  process.env.NEXT_PUBLIC_FIMIDX_LOGGER_ENABLED === "true";

export const fimidxWinstonLogger = winston.createLogger({
  level: "info",
  format: winston.format.json(),
  transports: compact([
    fimidxLoggerEnabled
      ? new FimidxWinstonTransport({
          fimidxLogger: fimidxLogger,
        })
      : null,
    new winston.transports.Console({
      format: winston.format.json(),
    }),
  ]),
});
