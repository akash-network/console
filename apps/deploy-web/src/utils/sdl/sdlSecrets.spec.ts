import { describe, expect, it } from "bun:test";

import type { SdlBuilderFormValuesType, ServiceType } from "@src/types";
import { defaultServiceWithPlacement } from "./data";
import {
  credentialSecretSlotKey,
  envSecretSlotKey,
  isProtectedByDefault,
  isReservedSdlValue,
  isSdlReference,
  isValidSecretName,
  resolveSdlSecrets,
  secretNameOf,
  secretReferenceNamesIn,
  secretReferenceOf,
  withSecretsMarkedLike
} from "./sdlSecrets";

describe("sdlSecrets", () => {
  describe(isSdlReference.name, () => {
    it("recognizes a secret reference", () => {
      expect(isSdlReference("ac-secret://API_KEY")).toBe(true);
    });

    it("recognizes a reference of a kind it does not know", () => {
      expect(isSdlReference("ac-vault://path")).toBe(true);
    });

    it("rejects a value that merely opens with the prefix", () => {
      expect(isSdlReference("ac-secret://not valid")).toBe(false);
      expect(isSdlReference("ac-milan")).toBe(false);
    });

    it("rejects a plain value", () => {
      expect(isSdlReference("hunter2")).toBe(false);
    });
  });

  describe(isReservedSdlValue.name, () => {
    it("is true for anything opening with the reference prefix, valid reference or not", () => {
      expect(isReservedSdlValue("ac-secret://API_KEY")).toBe(true);
      expect(isReservedSdlValue("ac-milan")).toBe(true);
    });

    it("is false for a plain value", () => {
      expect(isReservedSdlValue("milan-ac")).toBe(false);
    });
  });

  describe(secretNameOf.name, () => {
    it("reads the name out of a secret reference", () => {
      expect(secretNameOf("ac-secret://DB_URL")).toBe("DB_URL");
    });

    it("is null for a reference of another kind", () => {
      expect(secretNameOf("ac-vault://DB_URL")).toBeNull();
    });

    it("is null for a plain value", () => {
      expect(secretNameOf("DB_URL")).toBeNull();
    });
  });

  describe(isProtectedByDefault.name, () => {
    it.each(["s0_e2", "s12_e34", "s1_e0_2", "s1_e0_10"])("is true for a secret named %s, as the api names a value it sealed on its own", name => {
      expect(isProtectedByDefault(`ac-secret://${name}`)).toBe(true);
    });

    it.each([
      ["a secret the user named", "ac-secret://DB_PASSWORD"],
      ["a registry credential the api sealed", "ac-secret://s0_c_password"],
      ["a name carrying more before the api's spelling", "ac-secret://xs0_e0"],
      ["a name carrying more after the api's spelling", "ac-secret://s0_e0x"],
      ["a reference of another kind", "ac-vault://s0_e0"],
      ["a plain value spelled like the api's name", "s0_e0"]
    ])("is false for %s", (_case, value) => {
      expect(isProtectedByDefault(value)).toBe(false);
    });
  });

  describe(secretReferenceOf.name, () => {
    it("spells the reference the api resolves against a sealed name", () => {
      expect(secretReferenceOf("DB_URL")).toBe("ac-secret://DB_URL");
    });
  });

  describe(isValidSecretName.name, () => {
    it.each(["API_KEY", "_private", "a1", "A".repeat(64)])("accepts %s", name => {
      expect(isValidSecretName(name)).toBe(true);
    });

    it.each(["1abc", "my.var", "with-dash", "", "A".repeat(65)])("rejects %p", name => {
      expect(isValidSecretName(name)).toBe(false);
    });
  });

  describe(secretReferenceNamesIn.name, () => {
    it("collects the names referenced from env entries and registry credentials across services", () => {
      const sdl = [
        'version: "2.0"',
        "services:",
        "  web:",
        "    image: nginx",
        "    env:",
        '      - "PORT=80"',
        '      - "API_KEY=ac-secret://API_KEY"',
        "    credentials:",
        "      host: ghcr.io",
        "      username: ac-secret://REGISTRY_USERNAME",
        "      password: ac-secret://REGISTRY_PASSWORD",
        "  api:",
        "    image: node",
        "    env:",
        '      - "DB_URL=ac-secret://DB_URL"',
        '      - "HOME"'
      ].join("\n");

      expect(secretReferenceNamesIn(sdl)).toEqual(new Set(["API_KEY", "REGISTRY_USERNAME", "REGISTRY_PASSWORD", "DB_URL"]));
    });

    it("ignores references of another kind and plain values", () => {
      const sdl = 'version: "2.0"\nservices:\n  web:\n    image: nginx\n    env:\n      - "A=ac-vault://A"\n      - "B=plain"\n';

      expect(secretReferenceNamesIn(sdl)).toEqual(new Set());
    });

    it("is empty for an sdl that does not parse", () => {
      expect(secretReferenceNamesIn("services: [")).toEqual(new Set());
    });

    it("is empty for an sdl that parses to nothing", () => {
      expect(secretReferenceNamesIn("")).toEqual(new Set());
    });

    it("is empty when services is a sequence rather than a mapping", () => {
      const sdl = 'version: "2.0"\nservices:\n  - env:\n      - "A=ac-secret://A"\n';

      expect(secretReferenceNamesIn(sdl)).toEqual(new Set());
    });

    it("ignores an env entry that is not a string", () => {
      const sdl = 'version: "2.0"\nservices:\n  web:\n    image: nginx\n    env:\n      - 42\n';

      expect(secretReferenceNamesIn(sdl)).toEqual(new Set());
    });

    it("ignores a bare env entry, which names a variable rather than assigning one", () => {
      const sdl = 'version: "2.0"\nservices:\n  web:\n    image: nginx\n    env:\n      - "ac-secret://LOOKS_LIKE_ONE"\n';

      expect(secretReferenceNamesIn(sdl)).toEqual(new Set());
    });

    it("reads a reference assigned to a single character key", () => {
      const sdl = 'version: "2.0"\nservices:\n  web:\n    image: nginx\n    env:\n      - "A=ac-secret://SHORT_KEY"\n';

      expect(secretReferenceNamesIn(sdl)).toEqual(new Set(["SHORT_KEY"]));
    });

    it("ignores credentials that are not a mapping", () => {
      const sdl = 'version: "2.0"\nservices:\n  web:\n    image: nginx\n    credentials: null\n';

      expect(secretReferenceNamesIn(sdl)).toEqual(new Set());
    });

    it("skips a service that is not a mapping and still reads the ones that are", () => {
      const sdl = 'version: "2.0"\nservices:\n  web: null\n  api:\n    image: nginx\n    env:\n      - "A=ac-secret://A"\n';

      expect(secretReferenceNamesIn(sdl)).toEqual(new Set(["A"]));
    });
  });

  describe(resolveSdlSecrets.name, () => {
    it("names a typed secret after its env key and collects the value under that name", () => {
      const values = formValues([service("web", { env: [env("API_KEY", "hunter2", true)] })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.get(envSecretSlotKey(0, 0))).toBe("ac-secret://API_KEY");
      expect(resolved.values).toEqual({ API_KEY: "hunter2" });
      expect(resolved.unresolved).toEqual([]);
    });

    it("leaves a plain variable out of the references and the values", () => {
      const values = formValues([service("web", { env: [env("PORT", "8080", false)] })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.size).toBe(0);
      expect(resolved.values).toEqual({});
    });

    it("collects a secret named __proto__ as a value of its own rather than reassigning the prototype", () => {
      const values = formValues([service("web", { env: [env("__proto__", "hunter2", true)] })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.get(envSecretSlotKey(0, 0))).toBe("ac-secret://__proto__");
      expect(JSON.stringify(resolved.values)).toBe('{"__proto__":"hunter2"}');
    });

    it("keeps a secret value exactly as typed rather than trimming it", () => {
      const values = formValues([service("web", { env: [env("TOKEN", " spaced ", true)] })]);

      expect(resolveSdlSecrets(values, { sealSecrets: true }).values).toEqual({ TOKEN: " spaced " });
    });

    it("suffixes the name when another service already claimed the same key", () => {
      const values = formValues([service("web", { env: [env("TOKEN", "a", true)] }), service("api", { env: [env("TOKEN", "b", true)] })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.get(envSecretSlotKey(0, 0))).toBe("ac-secret://TOKEN");
      expect(resolved.references.get(envSecretSlotKey(1, 0))).toBe("ac-secret://TOKEN_2");
      expect(resolved.values).toEqual({ TOKEN: "a", TOKEN_2: "b" });
    });

    it("never mints a name a kept reference already stands on, wherever it stands", () => {
      const values = formValues([service("web", { env: [env("TOKEN", "typed", true)] }), service("api", { env: [env("OTHER", "ac-secret://TOKEN", true)] })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.get(envSecretSlotKey(0, 0))).toBe("ac-secret://TOKEN_2");
      expect(resolved.values).toEqual({ TOKEN_2: "typed" });
    });

    it("carries a reference-valued secret through verbatim and reports it as unresolved when nothing holds it", () => {
      const values = formValues([service("web", { env: [env("DB_URL", "ac-secret://DB_URL", true)] })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.get(envSecretSlotKey(0, 0))).toBe("ac-secret://DB_URL");
      expect(resolved.values).toEqual({});
      expect(resolved.unresolved).toEqual([{ serviceTitle: "web", label: "DB_URL", name: "DB_URL", isKeptReference: true }]);
    });

    it("does not report a reference-valued secret whose name the caller says is held", () => {
      const values = formValues([service("web", { env: [env("DB_URL", "ac-secret://DB_URL", true)] })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true, heldNames: ["DB_URL"] });

      expect(resolved.unresolved).toEqual([]);
    });

    it("still emits a reference for a secret with no value yet, and reports it as unresolved", () => {
      const values = formValues([service("web", { env: [env("API_KEY", "", true)] })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.get(envSecretSlotKey(0, 0))).toBe("ac-secret://API_KEY");
      expect(resolved.values).toEqual({});
      expect(resolved.unresolved).toEqual([{ serviceTitle: "web", label: "API_KEY", name: "API_KEY", isKeptReference: false }]);
    });

    it("seals typed registry credentials under fixed names when asked to", () => {
      const values = formValues([service("web", { hasCredentials: true, credentials: { host: "ghcr.io", username: "alice", password: "hunter22" } })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.get(credentialSecretSlotKey(0, "username"))).toBe("ac-secret://REGISTRY_USERNAME");
      expect(resolved.references.get(credentialSecretSlotKey(0, "password"))).toBe("ac-secret://REGISTRY_PASSWORD");
      expect(resolved.values).toEqual({ REGISTRY_USERNAME: "alice", REGISTRY_PASSWORD: "hunter22" });
    });

    it("leaves registry credentials alone unless asked to seal them", () => {
      const values = formValues([service("web", { hasCredentials: true, credentials: { host: "ghcr.io", username: "alice", password: "hunter22" } })]);

      const resolved = resolveSdlSecrets(values);

      expect(resolved.references.size).toBe(0);
      expect(resolved.values).toEqual({});
    });

    it("keeps a suffixed name within the length the api accepts by displacing the tail of a long key", () => {
      const longKey = "A".repeat(64);
      const values = formValues([
        service("web", { env: [{ id: "a", key: longKey, value: "one", isSecret: true }] }),
        service("api", { env: [{ id: "b", key: longKey, value: "two", isSecret: true }] })
      ]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      const names = Object.keys(resolved.values);
      expect(names).toHaveLength(2);
      names.forEach(name => expect(name.length).toBeLessThanOrEqual(64));
      expect(new Set(names).size).toBe(2);
    });

    it("suffixes registry credential names when a second service also has credentials", () => {
      const credentials = { host: "ghcr.io", username: "alice", password: "hunter22" };
      const values = formValues([service("web", { hasCredentials: true, credentials }), service("api", { hasCredentials: true, credentials })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.get(credentialSecretSlotKey(1, "password"))).toBe("ac-secret://REGISTRY_PASSWORD_2");
    });

    it("gives way to an env secret that already took a registry name", () => {
      const values = formValues([
        service("web", {
          env: [env("REGISTRY_PASSWORD", "x", true)],
          hasCredentials: true,
          credentials: { host: "ghcr.io", username: "alice", password: "hunter22" }
        })
      ]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.get(credentialSecretSlotKey(0, "password"))).toBe("ac-secret://REGISTRY_PASSWORD_2");
    });

    it("carries a kept registry password through verbatim and reports it as unresolved when nothing holds it", () => {
      const values = formValues([
        service("web", { hasCredentials: true, credentials: { host: "ghcr.io", username: "alice", password: "ac-secret://REGISTRY_PASSWORD" } })
      ]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.get(credentialSecretSlotKey(0, "password"))).toBe("ac-secret://REGISTRY_PASSWORD");
      expect(resolved.values).toEqual({ REGISTRY_USERNAME: "alice" });
      expect(resolved.unresolved).toEqual([{ serviceTitle: "web", label: "registry password", name: "REGISTRY_PASSWORD", isKeptReference: true }]);
    });

    it("emits nothing for an empty registry username", () => {
      const values = formValues([service("web", { hasCredentials: true, credentials: { host: "ghcr.io", username: "", password: "hunter22" } })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.has(credentialSecretSlotKey(0, "username"))).toBe(false);
      expect(resolved.values).toEqual({ REGISTRY_PASSWORD: "hunter22" });
    });

    it("ignores credentials the service has switched off", () => {
      const values = formValues([service("web", { hasCredentials: false, credentials: { host: "ghcr.io", username: "alice", password: "hunter22" } })]);

      const resolved = resolveSdlSecrets(values, { sealSecrets: true });

      expect(resolved.references.size).toBe(0);
    });
  });

  describe(withSecretsMarkedLike.name, () => {
    it("marks a variable whose key another copy holds as a secret, whatever value or padding it holds there", () => {
      const values = formValues([service("web", { env: [env("API_KEY ", "hunter2", false)] })]);

      const marked = withSecretsMarkedLike(values, [service("api", { env: [env(" API_KEY", "rotated", true)] })]);

      expect(marked.services[0].env).toEqual([env("API_KEY ", "hunter2", true)]);
    });

    it("marks a variable whose value another copy holds as a secret, under whatever key", () => {
      const values = formValues([service("web", { env: [env("API_KEY", "hunter2", false)] })]);

      const marked = withSecretsMarkedLike(values, [service("web", { env: [env("OPENAI_KEY", "hunter2", true)] })]);

      expect(marked.services[0].env).toEqual([env("API_KEY", "hunter2", true)]);
    });

    it("leaves a variable whose key the other copy holds only as a plain variable, whatever value it holds there", () => {
      const values = formValues([service("web", { env: [env("API_KEY", "hunter2", false)] })]);

      const marked = withSecretsMarkedLike(values, [service("web", { env: [env("API_KEY", "edited", false)] })]);

      expect(marked.services[0].env).toEqual([env("API_KEY", "hunter2", false)]);
    });

    it("leaves a value the other copy also holds in a plain variable, which sealing here would not hide", () => {
      const values = formValues([service("web", { env: [env("RETRY_DELAY", "1234", false)] })]);

      const marked = withSecretsMarkedLike(values, [service("web", { env: [env("DB_PASSWORD", "1234", true), env("RETRY_DELAY", "1234", false)] })]);

      expect(marked.services[0].env).toEqual([env("RETRY_DELAY", "1234", false)]);
    });

    it("drops the value of a variable whose key cannot name a secret, rather than minting a reference it cannot read back", () => {
      const values = formValues([service("web", { env: [env("my-config.value", "hunter2", false)] })]);

      const marked = withSecretsMarkedLike(values, [service("web", { env: [env("my-config.value", "hunter2", true)] })]);

      expect(marked.services[0].env).toEqual([env("my-config.value", "", false)]);
    });

    it("leaves a variable with no value, which holds nothing to seal", () => {
      const values = formValues([service("web", { env: [env("API_KEY", "", false)] })]);

      const marked = withSecretsMarkedLike(values, [service("web", { env: [env("API_KEY", "", true)] })]);

      expect(marked.services[0].env).toEqual([env("API_KEY", "", false)]);
    });

    it("keeps the rest of the deployment as it was", () => {
      const values = formValues([service("web", { image: "nginx:1.25", env: [env("LOG_LEVEL", "debug", false)] }), service("api", { env: undefined })]);

      const marked = withSecretsMarkedLike(values, [service("web", { env: [env("API_KEY", "hunter2", true)] })]);

      expect(marked).toEqual(values);
    });
  });

  function env(key: string, value: string, isSecret: boolean): NonNullable<ServiceType["env"]>[number] {
    return { id: `${key}-id`, key, value, isSecret };
  }

  function service(title: string, overrides: Partial<ServiceType>): ServiceType {
    return { ...defaultServiceWithPlacement().services[0], id: `${title}-id`, title, ...overrides };
  }

  function formValues(services: ServiceType[]): SdlBuilderFormValuesType {
    const base = defaultServiceWithPlacement();
    return { ...base, services: services.map(entry => ({ ...entry, placementId: base.placements[0].id })) };
  }
});
