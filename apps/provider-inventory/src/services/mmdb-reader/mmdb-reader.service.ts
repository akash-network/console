import type { CityResponse } from "maxmind";
import { Reader } from "maxmind";
import { singleton } from "tsyringe";

export type CityReader = Pick<Reader<CityResponse>, "get">;

@singleton()
export class MmdbReaderService {
  open = (database: Buffer): CityReader => new Reader<CityResponse>(database);
}
