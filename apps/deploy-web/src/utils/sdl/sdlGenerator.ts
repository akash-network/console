import yaml from "js-yaml";

import { isLogCollectorService } from "@src/components/sdl/LogCollectorControl/LogCollectorControl";
import type { ExposeType, PlacementType, ProfileGpuModelType, SdlBuilderFormValuesType, ServiceExposeHTTPProxyType, ServiceType } from "@src/types";
import { defaultHttpOptions } from "./data";
import { sdlRegionOf } from "./placementRegions";
import { parseSvcCommand } from "./sdlImport";
import { credentialSecretSlotKey, envSecretSlotKey, isSdlReference, resolveSdlSecrets } from "./sdlSecrets";

const LOG_COLLECTOR_PERMISSIONS = { read: ["deployment", "logs", "events"] };

export interface GenerateSdlOptions {
  /** Emits every secret, env and registry credential alike, as a reference for the create to seal values under, instead of as typed. */
  sealSecrets?: boolean;
}

/**
 * Converts the Command and Arguments form fields (one array token per line) into
 * the SDL `command`/`args` arrays. Tokens are trimmed and empty lines dropped. The
 * user's tokens are preserved verbatim; no shell wrapper (e.g. `sh -c`) is forced.
 */
export const buildCommand = (command: string): string[] => {
  return command
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);
};

/**
 * Builds the GPU `attributes` map with `interconnect` emitted before `vendor` to match the canonical SDL
 * key order. The interconnect key is present only when the profile opted in (`[]` implicit, `{ group }` explicit).
 */
const buildGpuAttributes = (interconnect: { group?: string } | undefined): Record<string, any> => {
  const attributes: Record<string, any> = {};
  if (interconnect) {
    attributes.interconnect = interconnect.group !== undefined ? { group: interconnect.group } : [];
  }
  attributes.vendor = {};
  return attributes;
};

type PlacementVerification = NonNullable<PlacementType["verification"]>;
type SdlVerificationRequirement = {
  min_tier: PlacementVerification["minTier"];
  capabilities?: PlacementVerification["capabilities"];
  auditors?: string[];
  auditor_mode?: PlacementVerification["auditorMode"];
  min_auditor_count?: PlacementVerification["minAuditorCount"];
};

const buildVerificationRequirement = (verification: PlacementVerification): SdlVerificationRequirement => {
  const requirement: SdlVerificationRequirement = { min_tier: verification.minTier };

  if (verification.capabilities?.length) {
    requirement.capabilities = verification.capabilities;
  }
  if (verification.auditors?.length) {
    requirement.auditors = verification.auditors.map(auditor => auditor.value);
  }
  if (verification.auditorMode) {
    requirement.auditor_mode = verification.auditorMode;
  }
  if (verification.minAuditorCount !== undefined) {
    requirement.min_auditor_count = verification.minAuditorCount;
  }

  return requirement;
};

/** A typed secret with no reference minted for it is blanked rather than written out, because an unsealed document is kept in the draft and offered for export. */
function plainEnvValueOf(variable: { value?: string; isSecret?: boolean }): string {
  const value = variable.value?.trim() ?? "";
  if (!variable.isSecret) return value;
  return isSdlReference(value) ? value : "";
}

export const generateSdl = (formValues: SdlBuilderFormValuesType, options: GenerateSdlOptions = {}) => {
  const sdl: Record<string, any> = { version: "2.0", services: {}, profiles: { compute: {}, placement: {} }, deployment: {} };

  // Optional deployment-level reclamation requirement. Omitted entirely when unset ("Any"), which
  // signals the user has no minimum-window requirement.
  if (formValues.reclamationMinWindow) {
    sdl.reclamation = { min_window: formValues.reclamationMinWindow };
  }

  const placementById = new Map<string, PlacementType>(formValues.placements.map(p => [p.id, p]));
  const secrets = resolveSdlSecrets(formValues, { sealSecrets: options.sealSecrets });

  formValues.placements.forEach(placement => {
    sdl.profiles.placement[placement.name] = { pricing: {} };

    if ((placement.signedBy?.anyOf?.length || 0) > 0) {
      sdl.profiles.placement[placement.name].signedBy = {
        anyOf: placement.signedBy?.anyOf.map(x => x.value)
      };
    }

    if ((placement.signedBy?.allOf?.length || 0) > 0) {
      sdl.profiles.placement[placement.name].signedBy = sdl.profiles.placement[placement.name].signedBy || {};
      sdl.profiles.placement[placement.name].signedBy.allOf = placement.signedBy?.allOf.map(x => x.value);
    }

    if (placement.verification) {
      sdl.profiles.placement[placement.name].verification = buildVerificationRequirement(placement.verification);
    }

    if ((placement.attributes?.length || 0) > 0) {
      sdl.profiles.placement[placement.name].attributes = placement.attributes?.reduce<Record<string, string>>(
        (acc, curr) => ((acc[curr.key] = curr.value), acc),
        {}
      );
    }

    const sdlRegion = sdlRegionOf(placement.regions);
    if (sdlRegion) {
      sdl.profiles.placement[placement.name].attributes = {
        ...(sdl.profiles.placement[placement.name].attributes || {}),
        "location-region": sdlRegion.toLowerCase()
      };
    }
  });

  formValues.services.forEach((service, serviceIndex) => {
    const placement = placementById.get(service.placementId);
    if (!placement) {
      throw new Error(`Service "${service.title}" references unknown placementId "${service.placementId}"`);
    }

    sdl.services[service.title] = {
      image: service.image,

      credentials: service.hasCredentials ? credentialsWithReferences(service, serviceIndex, secrets.references) : undefined,

      expose: service.expose.map(e => {
        const _expose: Record<string, any> = { port: e.port };

        if (e.as) {
          _expose["as"] = e.as;
        }

        const accept = e.accept?.map(a => a.value);
        if ((accept?.length || 0) > 0) {
          _expose["accept"] = accept;
        }

        const proto = getProto(e);
        if (proto) {
          _expose["proto"] = proto;
        }

        const to = e.to?.map(to => ({ ["service"]: to.value }));
        _expose["to"] = [
          {
            global: !!e.global,
            ...(e.ipName ? { ip: e.ipName } : {})
          }
        ].concat(to as any);

        if (e.hasCustomHttpOptions) {
          const httpOptions: Record<string, any> = {
            max_body_size: e.httpOptions?.maxBodySize ?? defaultHttpOptions.maxBodySize,
            read_timeout: e.httpOptions?.readTimeout ?? defaultHttpOptions.readTimeout,
            send_timeout: e.httpOptions?.sendTimeout ?? defaultHttpOptions.sendTimeout,
            next_cases: e.httpOptions?.nextCases ?? defaultHttpOptions.nextCases,
            next_tries: e.httpOptions?.nextTries ?? defaultHttpOptions.nextTries,
            next_timeout: e.httpOptions?.nextTimeout ?? defaultHttpOptions.nextTimeout
          };
          _expose["http_options"] = httpOptions;

          const proxy = buildHttpProxyYaml(e.httpOptions?.proxy);
          if (proxy) httpOptions.proxy = proxy;
        }

        return _expose;
      })
    };

    const command = sdlTokensOf(service.command?.command, service.command?.importedCommand);
    if (command.length > 0) {
      sdl.services[service.title].command = command;
    }

    const args = sdlTokensOf(service.command?.arg, service.command?.importedArg);
    if (args.length > 0) {
      sdl.services[service.title].args = args;
    }

    if ((service.env?.length || 0) > 0) {
      sdl.services[service.title].env = service.env?.map(
        (e, envIndex) => `${e.key.trim()}=${secrets.references.get(envSecretSlotKey(serviceIndex, envIndex)) ?? plainEnvValueOf(e)}`
      );
    }

    sdl.profiles.compute[service.title] = {
      resources: {
        cpu: {
          units: service.profile.cpu,
          ...(service.profile.arch ? { attributes: { arch: service.profile.arch } } : {})
        },
        memory: {
          size: `${service.profile.ram}${service.profile.ramUnit}`
        },
        storage: [
          {
            size: `${service.profile.storage[0].size}${service.profile.storage[0].unit}`
          }
        ]
      }
    };

    if (service.profile.hasGpu) {
      sdl.profiles.compute[service.title].resources.gpu = {
        units: service.profile.gpu,
        attributes: buildGpuAttributes(service.profile.interconnect)
      };

      const vendors =
        service.profile.gpuModels?.reduce<Record<string, ProfileGpuModelType[]>>((group, model) => {
          const { vendor } = model;
          group[vendor] = group[vendor] ?? [];
          group[vendor].push(model);
          return group;
        }, {}) || {};

      for (const [vendor, models] of Object.entries(vendors)) {
        const mappedModels = uniqueGpuModelsOf(models);

        sdl.profiles.compute[service.title].resources.gpu.attributes.vendor[vendor] = mappedModels.length > 0 ? mappedModels : null;
      }
    }

    if (service.profile.storage.length > 1) {
      sdl.services[service.title].params = {
        storage: {}
      };

      service.profile.storage.slice(1).forEach(storage => {
        if (storage.name) {
          sdl.services[service.title].params.storage[storage.name] = {
            mount: storage.mount,
            readOnly: !!storage.isReadOnly
          };
        }

        sdl.profiles.compute[service.title].resources.storage.push({
          name: storage.name,
          size: `${storage.size}${storage.unit}`,
          ...(storage.isPersistent || storage.type
            ? {
                attributes: {
                  persistent: storage.isPersistent,
                  class: storage.type
                }
              }
            : {})
        });
      });
    }

    const permissions = isLogCollectorService(service) ? LOG_COLLECTOR_PERMISSIONS : service.params?.permissions;
    if (permissions) {
      sdl.services[service.title].params = {
        ...sdl.services[service.title].params,
        permissions
      };
    }

    // Preserve the TEE param through the round-trip even though the builder UI cannot edit it yet.
    if (service.params?.tee) {
      sdl.services[service.title].params = {
        ...sdl.services[service.title].params,
        tee: service.params.tee
      };
    }

    sdl.profiles.placement[placement.name].pricing[service.title] = {
      denom: service.pricing.denom,
      amount: service.pricing.amount
    };

    if (service.expose.some(exp => exp.ipName)) {
      sdl["endpoints"] = sdl["endpoints"] || {};

      service.expose
        .filter((exp): exp is ExposeType & { ipName: string } => !!exp.ipName)
        .forEach(exp => {
          sdl["endpoints"][exp.ipName] = {
            kind: "ip"
          };
        });
    }

    sdl.deployment[service.title] = {
      [placement.name]: {
        profile: service.title,
        count: service.count
      }
    };
  });

  const result = yaml.dump(sdl, {
    indent: 2,
    quotingType: '"',
    styles: {
      "!!null": "empty"
    }
  });

  return `---
${result}`;
};

/** Tokens an SDL wrote in a way the form's one-per-line text cannot hold stand for as long as that text still reads as they imported. */
function sdlTokensOf(text: string | undefined, importedTokens: string[] | undefined): string[] {
  return importedTokens && text === parseSvcCommand(importedTokens) ? importedTokens : buildCommand(text ?? "");
}

/** Swaps each sealed credential for its reference, so a typed registry secret never reaches the SDL; the rest is emitted as typed. */
function credentialsWithReferences(service: ServiceType, serviceIndex: number, references: ReadonlyMap<string, string>): ServiceType["credentials"] {
  const credentials = service.credentials;
  if (!credentials) return undefined;

  return {
    ...credentials,
    username: references.get(credentialSecretSlotKey(serviceIndex, "username")) ?? credentials.username,
    password: references.get(credentialSecretSlotKey(serviceIndex, "password")) ?? credentials.password
  };
}

/** Builds the SDL `http_options.proxy` map: `buffering_disable` is emitted only when true (false is the default), and every other field is emitted whenever explicitly defined so a defined 0 survives rather than being dropped. */
function buildHttpProxyYaml(proxy?: ServiceExposeHTTPProxyType): Record<string, number | boolean> | undefined {
  if (!proxy) return undefined;

  const result: Record<string, number | boolean> = {};
  if (proxy.bufferingDisable) result.buffering_disable = true;
  if (proxy.bufferSize !== undefined) result.buffer_size = proxy.bufferSize;
  if (proxy.buffersNumber !== undefined) result.buffers_number = proxy.buffersNumber;
  if (proxy.buffersSize !== undefined) result.buffers_size = proxy.buffersSize;
  if (proxy.busyBuffersSize !== undefined) result.busy_buffers_size = proxy.busyBuffersSize;
  if (proxy.connectTimeout !== undefined) result.connect_timeout = proxy.connectTimeout;

  return Object.keys(result).length ? result : undefined;
}

/**
 * Returns the SDL proto value for an expose entry. SDL omits the proto field
 * for HTTP exposes (it is the default), so http maps to null.
 */
const getProto = (expose: ExposeType) => {
  if (expose.proto && expose.proto === "http") {
    return null;
  } else {
    return expose.proto;
  }
};

type SdlGpuModel = { model: string; ram?: string; interface?: string };

/** The chain refuses a deployment whose GPU lists one model twice, so two rows picking the same GPU are written once. */
function uniqueGpuModelsOf(models: ProfileGpuModelType[]): SdlGpuModel[] {
  const unique = new Map<string, SdlGpuModel>();

  for (const { name, memory, interface: gpuInterface } of models) {
    if (!name) continue;

    const model: SdlGpuModel = { model: name, ...(memory && { ram: memory }), ...(gpuInterface && { interface: gpuInterface }) };
    unique.set(JSON.stringify(model), model);
  }

  return [...unique.values()];
}
