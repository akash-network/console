export interface ProviderVersions {
  akashVersion: string | null;
  cosmosSdkVersion: string | null;
}

export interface IpLocation {
  region: string;
  regionCode: string;
  country: string;
  countryCode: string;
  lat: number;
  lon: number;
}

export interface ProviderLocation extends IpLocation {
  ip: string;
}

export interface ProviderToEnrich {
  owner: string;
  hostUri: string;
  ip: string | null;
}
