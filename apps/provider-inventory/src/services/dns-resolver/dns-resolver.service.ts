import { resolve4 } from "node:dns/promises";
import { singleton } from "tsyringe";

@singleton()
export class DnsResolverService {
  resolve4 = (hostname: string): Promise<string[]> => resolve4(hostname);
}
