import { readFileSync } from "node:fs";
import { Agent, type Dispatcher } from "undici";

export type KeyServiceTlsFiles = { caFile?: string; clientCertFile?: string; clientKeyFile?: string };

/** Gives no dispatcher when no file is named, which leaves the key service reached the way Node reaches any other host. */
export function createKeyServiceDispatcher({ caFile, clientCertFile, clientKeyFile }: KeyServiceTlsFiles): Dispatcher | undefined {
  if (!caFile && !clientCertFile && !clientKeyFile) return undefined;

  return new Agent({
    connect: {
      ca: caFile ? readFileSync(caFile) : undefined,
      cert: clientCertFile ? readFileSync(clientCertFile) : undefined,
      key: clientKeyFile ? readFileSync(clientKeyFile) : undefined,
      minVersion: "TLSv1.3"
    }
  });
}
