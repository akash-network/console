import type { SDLInput } from "@akashnetwork/chain-sdk";
import { yaml } from "@akashnetwork/chain-sdk";
import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { dump } from "js-yaml";

import { SDL_MAX_LENGTH } from "@src/deployment/config/sdl.config";
import { isSdlReference, MAX_SDL_REFERENCE_NAME_LENGTH, SdlReferenceService } from "@src/deployment/services/sdl-reference/sdl-reference.service";
import { SdlSecretsDerivationService } from "./sdl-secrets-derivation.service";

const IMAGE = "ghcr.io/akash-network/hello-akash-world:2.1.0";
const REGISTRY_HOST = "registry.example.test";
const REGISTRY_EMAIL = "ops@example.test";

describe(SdlSecretsDerivationService.name, () => {
  describe("when every env value is sealed", () => {
    it("takes an env value out and leaves a reference where it stood", () => {
      const { service } = setup();
      const token = faker.string.alphanumeric(24);
      const document = documentWith({ web: { env: [`API_TOKEN=${token}`] } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(secrets).toEqual({ s0_e0: token });
      expect(document.services.web.env).toEqual(["API_TOKEN=ac-secret://s0_e0"]);
    });

    it("names each position from its service's place in the document and its own", () => {
      const { service } = setup();
      const document = documentWith({
        web: { env: [`A=${faker.string.alphanumeric(8)}`, `B=${faker.string.alphanumeric(8)}`] },
        worker: { env: [`C=${faker.string.alphanumeric(8)}`] }
      });

      service.derive(document, { sealedEnv: "every-value" });

      expect(document.services.web.env).toEqual(["A=ac-secret://s0_e0", "B=ac-secret://s0_e1"]);
      expect(document.services.worker.env).toEqual(["C=ac-secret://s1_e0"]);
    });

    it("gives two services their own name for the same variable name", () => {
      const { service } = setup();
      const [web, worker] = [faker.string.alphanumeric(16), faker.string.alphanumeric(16)];

      const secrets = service.derive(documentWith({ web: { env: [`PASSWORD=${web}`] }, worker: { env: [`PASSWORD=${worker}`] } }), {
        sealedEnv: "every-value"
      });

      expect(secrets).toEqual({ s0_e0: web, s1_e0: worker });
    });

    it("takes both halves of a registry credential and leaves its host and email alone", () => {
      const { service } = setup();
      const [username, password] = [faker.string.alphanumeric(10), faker.internet.password()];
      const document = documentWith({ web: { credentials: { host: REGISTRY_HOST, email: REGISTRY_EMAIL, username, password } } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(secrets).toEqual({ s0_c_username: username, s0_c_password: password });
      expect(document.services.web.credentials).toEqual({
        host: REGISTRY_HOST,
        email: REGISTRY_EMAIL,
        username: "ac-secret://s0_c_username",
        password: "ac-secret://s0_c_password"
      });
    });

    it("takes an empty value out as an empty value rather than as no value at all", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["EXPLICITLY_EMPTY=", "INHERITED_FROM_HOST"] } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(secrets).toEqual({ s0_e0: "" });
      expect(document.services.web.env).toEqual(["EXPLICITLY_EMPTY=ac-secret://s0_e0", "INHERITED_FROM_HOST"]);
    });

    it("leaves a value that already names a secret alone, inventing no value for it", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["API_TOKEN=ac-secret://API_TOKEN", `LOG_LEVEL=${faker.string.alphanumeric(5)}`] } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(Object.keys(secrets)).toEqual(["s0_e1"]);
      expect(document.services.web.env![0]).toBe("API_TOKEN=ac-secret://API_TOKEN");
    });

    it("takes nothing from a document that carries no env and no credentials", () => {
      const { service } = setup();

      expect(service.derive(documentWith({ web: {} }), { sealedEnv: "every-value" })).toEqual({});
    });

    it.each([{ env: null }, {}])("leaves the service declaring %j untouched", overrides => {
      const { service } = setup();

      expect(service.derive(documentWith({ web: overrides }), { sealedEnv: "every-value" })).toEqual({});
    });
  });

  describe("when no env variable is named secret", () => {
    it("leaves every env value exactly as submitted", () => {
      const { service } = setup();
      const token = faker.string.alphanumeric(24);
      const document = documentWith({ web: { env: [`API_TOKEN=${token}`] } });

      const secrets = service.derive(document, { sealedEnv: new Set() });

      expect(secrets).toEqual({});
      expect(document.services.web.env).toEqual([`API_TOKEN=${token}`]);
    });

    it("still takes a registry credential, which is a secret whatever it holds", () => {
      const { service } = setup();
      const [username, password] = [faker.string.alphanumeric(10), faker.internet.password()];
      const document = documentWith({
        web: { env: [`LOG_LEVEL=${faker.string.alphanumeric(5)}`], credentials: { host: REGISTRY_HOST, username, password } }
      });

      const secrets = service.derive(document, { sealedEnv: new Set() });

      expect(secrets).toEqual({ s0_c_username: username, s0_c_password: password });
      expect(document.services.web.credentials!.password).toBe("ac-secret://s0_c_password");
    });

    it("takes both halves from every service that declares its own credentials block, not only the first", () => {
      const { service } = setup();
      const web = { host: REGISTRY_HOST, username: faker.string.alphanumeric(10), password: faker.internet.password() };
      const worker = { host: "other-registry.example.test", username: faker.string.alphanumeric(10), password: faker.internet.password() };
      const document = documentWith({ web: { credentials: web }, worker: { credentials: worker } });

      const secrets = service.derive(document, { sealedEnv: new Set() });

      expect(secrets).toEqual({
        s0_c_username: web.username,
        s0_c_password: web.password,
        s1_c_username: worker.username,
        s1_c_password: worker.password
      });
      expect(document.services.web.credentials).toMatchObject({ username: "ac-secret://s0_c_username", password: "ac-secret://s0_c_password" });
      expect(document.services.worker.credentials).toMatchObject({ username: "ac-secret://s1_c_username", password: "ac-secret://s1_c_password" });
    });

    it("leaves a credential that already names a secret alone", () => {
      const { service } = setup();
      const document = documentWith({
        web: { credentials: { host: REGISTRY_HOST, username: "ac-secret://REG_USER", password: "ac-secret://REG_PASS" } }
      });

      expect(service.derive(document, { sealedEnv: new Set() })).toEqual({});
    });
  });

  describe("when some env variables are named secret", () => {
    it("takes the value of a named variable out and leaves every other value as submitted", () => {
      const { service } = setup();
      const [token, logLevel] = [faker.string.alphanumeric(24), faker.string.alphanumeric(5)];
      const document = documentWith({ web: { env: [`LOG_LEVEL=${logLevel}`, `API_TOKEN=${token}`] } });

      const secrets = service.derive(document, { sealedEnv: new Set(["API_TOKEN"]) });

      expect(secrets).toEqual({ s0_e1: token });
      expect(document.services.web.env).toEqual([`LOG_LEVEL=${logLevel}`, "API_TOKEN=ac-secret://s0_e1"]);
    });

    it("takes a named variable out of every service that sets it", () => {
      const { service } = setup();
      const [web, worker] = [faker.string.alphanumeric(16), faker.string.alphanumeric(16)];
      const document = documentWith({ web: { env: [`PASSWORD=${web}`] }, worker: { env: ["MODE=batch", `PASSWORD=${worker}`] } });

      const secrets = service.derive(document, { sealedEnv: new Set(["PASSWORD"]) });

      expect(secrets).toEqual({ s0_e0: web, s1_e1: worker });
      expect(document.services.worker.env).toEqual(["MODE=batch", "PASSWORD=ac-secret://s1_e1"]);
    });

    it("matches a variable by its whole name, in the case it was written", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["API_TOKEN_TTL=60", "api_token=lower"] } });

      expect(service.derive(document, { sealedEnv: new Set(["API_TOKEN"]) })).toEqual({});
      expect(document.services.web.env).toEqual(["API_TOKEN_TTL=60", "api_token=lower"]);
    });

    it("still takes a registry credential, which no variable names", () => {
      const { service } = setup();
      const [username, password] = [faker.string.alphanumeric(10), faker.internet.password()];
      const document = documentWith({ web: { env: ["MODE=batch"], credentials: { host: REGISTRY_HOST, username, password } } });

      const secrets = service.derive(document, { sealedEnv: new Set(["API_TOKEN"]) });

      expect(secrets).toEqual({ s0_c_username: username, s0_c_password: password });
      expect(document.services.web.env).toEqual(["MODE=batch"]);
    });

    it("leaves a named variable that already names a secret alone", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["API_TOKEN=ac-secret://API_TOKEN"] } });

      expect(service.derive(document, { sealedEnv: new Set(["API_TOKEN"]) })).toEqual({});
      expect(document.services.web.env).toEqual(["API_TOKEN=ac-secret://API_TOKEN"]);
    });

    it("takes a named variable only at a position the caller bounds it to", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["API_TOKEN=stored"] }, worker: { env: ["API_TOKEN=written"] } });

      const secrets = service.derive(document, { sealedEnv: new Set(["API_TOKEN"]), onlyAt: new Set(["/services/worker/env/0"]) });

      expect(secrets).toEqual({ s1_e0: "written" });
      expect(document.services.web.env).toEqual(["API_TOKEN=stored"]);
    });
  });

  describe("unsetEnvVariablesOf", () => {
    it("reports no variable when every env value is sealed", () => {
      const { service } = setup();

      expect(service.unsetEnvVariablesOf(documentWith({ web: {} }), { sealedEnv: "every-value" })).toEqual([]);
    });

    it("reports no variable when none is named", () => {
      const { service } = setup();

      expect(service.unsetEnvVariablesOf(documentWith({ web: { env: ["A=one"] } }), { sealedEnv: new Set() })).toEqual([]);
    });

    it("reports no variable when a service sets each one named", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=one"] }, worker: { env: ["B=two"] } });

      expect(service.unsetEnvVariablesOf(document, { sealedEnv: new Set(["A", "B"]) })).toEqual([]);
    });

    it("reports each named variable that no service sets, in the order they were named", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=one"] } });

      expect(service.unsetEnvVariablesOf(document, { sealedEnv: new Set(["MISSPELT", "A", "ABSENT"]) })).toEqual(["MISSPELT", "ABSENT"]);
    });

    it("counts a variable that already names a secret as set", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=ac-secret://A"] } });

      expect(service.unsetEnvVariablesOf(document, { sealedEnv: new Set(["A"]) })).toEqual([]);
    });

    it("does not count a variable the service only inherits from its host", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["INHERITED_FROM_HOST"] } });

      expect(service.unsetEnvVariablesOf(document, { sealedEnv: new Set(["INHERITED_FROM_HOST"]) })).toEqual(["INHERITED_FROM_HOST"]);
    });

    it("reports a variable set only at a position outside the caller's bound", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=stored", "B=written"] } });
      const onlyAt = new Set(["/services/web/env/1"]);

      expect(service.unsetEnvVariablesOf(document, { sealedEnv: new Set(["A", "B"]), onlyAt })).toEqual(["A"]);
    });

    it("leaves the document as it was given", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=one"] } });

      service.unsetEnvVariablesOf(document, { sealedEnv: new Set(["A"]) });

      expect(document.services.web.env).toEqual(["A=one"]);
    });
  });

  describe("whether a value already names a secret, which the grammar decides and not the prefix", () => {
    it.each(["ac-secret://TOKEN", "ac-secret://PROD_DB", "ac-var://MODE"])("leaves %j where it stands, the grammar accepting it whole", value => {
      const { service } = setup();
      const document = documentWith({ web: { env: [`T=${value}`] } });

      expect(service.derive(document, { sealedEnv: "every-value" })).toEqual({});
      expect(document.services.web.env).toEqual([`T=${value}`]);
    });

    it.each(["ac-dc", "prefix-ac-secret://T", "ac-secret://T suffix", "ac-secret://T\n", `ac-${"z".repeat(17)}://T`])(
      "takes %j out, the grammar refusing it as a reference",
      value => {
        const { service } = setup();
        const document = documentWith({ web: { env: [`T=${value}`] } });

        expect(service.derive(document, { sealedEnv: "every-value" })).toEqual({ s0_e0: value });
        expect(document.services.web.env).toEqual(["T=ac-secret://s0_e0"]);
      }
    );

    it("leaves the reference of every service that carries one", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["T=ac-secret://T"] }, worker: { env: ["T=ac-secret://T"] } });

      expect(service.derive(document, { sealedEnv: "every-value" })).toEqual({});
      expect(document.services.web.env).toEqual(["T=ac-secret://T"]);
      expect(document.services.worker.env).toEqual(["T=ac-secret://T"]);
    });

    it("takes a value containing an equals sign whole, splitting only on the first", () => {
      const { service } = setup();
      const url = `postgres://u:${faker.internet.password()}@h:5432/db?ssl=true&a=b`;
      const document = documentWith({ web: { env: [`DATABASE_URL=${url}`] } });

      expect(service.derive(document, { sealedEnv: "every-value" })).toEqual({ s0_e0: url });
      expect(document.services.web.env).toEqual(["DATABASE_URL=ac-secret://s0_e0"]);
    });
  });

  describe("a copy of a value the document made for itself", () => {
    it("rewrites the env declaration an aliased list is shared through, and the copy in args with it", () => {
      const { service } = setup();
      const token = faker.string.alphanumeric(12);
      const document = yaml.raw<SDLInput>(sdlSharingOneListBetweenEnvAndArgs(`API_TOKEN=${token}`));

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(secrets).toEqual({ s0_e0: token });
      expect(document.services.web.env).toEqual(["API_TOKEN=ac-secret://s0_e0"]);
      expect(document.services.web.args).toEqual(["API_TOKEN=ac-secret://s0_e0"]);
    });

    it("leaves a value typed out a second time in args, which the env declaration cannot reach", () => {
      const { service } = setup();
      const token = faker.string.alphanumeric(12);
      const document = documentWith({ web: { env: [`API_TOKEN=${token}`], args: [`--token=${token}`] } });

      service.derive(document, { sealedEnv: "every-value" });

      expect(document.services.web.env).toEqual(["API_TOKEN=ac-secret://s0_e0"]);
      expect(document.services.web.args).toEqual([`--token=${token}`]);
    });
  });

  describe("a node two services share through a yaml anchor", () => {
    it("mints one name for one shared credentials block rather than one per service", () => {
      const { service } = setup();
      const password = faker.internet.password();
      const document = yaml.raw<SDLInput>(sdlSharingCredentials(password));

      const secrets = service.derive(document, { sealedEnv: new Set() });

      expect(Object.keys(secrets)).toEqual(["s0_c_username", "s0_c_password"]);
      expect(secrets.s0_c_password).toBe(password);
      expect(document.services.web.credentials!.password).toBe("ac-secret://s0_c_password");
      expect(document.services.worker.credentials!.password).toBe("ac-secret://s0_c_password");
    });

    it("mints one name for one shared env list rather than one per service", () => {
      const { service } = setup();
      const token = faker.string.alphanumeric(20);
      const document = yaml.raw<SDLInput>(sdlSharingEnv(`API_TOKEN=${token}`));

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(secrets).toEqual({ s0_e0: token });
      expect(document.services.web.env).toEqual(["API_TOKEN=ac-secret://s0_e0"]);
      expect(document.services.worker.env).toEqual(["API_TOKEN=ac-secret://s0_e0"]);
    });
  });

  describe("a name another slot in the same document is already standing on", () => {
    it("does not mint the name a reference elsewhere already holds", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=plain", "B=ac-secret://s0_e0"] } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(Object.keys(secrets)).not.toContain("s0_e0");
    });

    it("leaves that reference resolving to its own stored value rather than to the derived one", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=plain", "B=ac-secret://s0_e0"] } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(document.services.web.env).toEqual(["A=ac-secret://s0_e0_2", "B=ac-secret://s0_e0"]);
      expect(secrets).toEqual({ s0_e0_2: "plain" });
    });

    it("walks the suffix upward when the spelling it falls back to is taken as well", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=plain", "B=ac-secret://s0_e0", "C=ac-secret://s0_e0_2"] } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(secrets).toEqual({ s0_e0_3: "plain" });
      expect(document.services.web.env).toEqual(["A=ac-secret://s0_e0_3", "B=ac-secret://s0_e0", "C=ac-secret://s0_e0_2"]);
    });

    it("keeps one name per slot when positions have shifted under the references", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["B=ac-secret://s0_e1", "C=plain"] } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(secrets).toEqual({ s0_e1_2: "plain" });
      expect(document.services.web.env).toEqual(["B=ac-secret://s0_e1", "C=ac-secret://s0_e1_2"]);
    });

    it("mints a name unique in the document, whatever it happens to spell", () => {
      const { service, sdlReferenceService } = setup();
      const document = documentWith({ web: { env: ["A=ac-secret://s0_e0", "B=resupplied"] } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(Object.keys(secrets)).toHaveLength(1);
      expect(Object.keys(secrets)[0]).not.toBe("s0_e0");
      expect(sdlReferenceService.validate(document)).toEqual([]);
    });

    it("mints a fresh name for a credential even when a seal supplied the env values", () => {
      const { service } = setup();
      const document = documentWith({
        web: { env: ["A=ac-secret://MY_TOKEN"], credentials: { host: REGISTRY_HOST, username: "u", password: "p" } }
      });

      const secrets = service.derive(document, { sealedEnv: new Set() });

      expect(Object.keys(secrets).sort()).toEqual(["s0_c_password", "s0_c_username"]);
      expect(document.services.web.env).toEqual(["A=ac-secret://MY_TOKEN"]);
    });

    it("avoids a client-chosen seal name a credential position would otherwise mint onto", () => {
      const { service } = setup();
      const document = documentWith({
        web: { env: ["A=ac-secret://s0_c_username"], credentials: { host: REGISTRY_HOST, username: "u", password: "p" } }
      });

      const secrets = service.derive(document, { sealedEnv: new Set() });

      expect(Object.keys(secrets)).not.toContain("s0_c_username");
      expect(document.services.web.env).toEqual(["A=ac-secret://s0_c_username"]);
    });

    it("gives every colliding slot a name of its own rather than one they share", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=first", "B=second", "C=ac-secret://s0_e0", "D=ac-secret://s0_e1"] } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(Object.keys(secrets)).toHaveLength(2);
      expect(new Set(Object.values(secrets))).toEqual(new Set(["first", "second"]));
    });

    it("avoids a name a registry credential reference is standing on", () => {
      const { service } = setup();
      const document = documentWith({
        web: { credentials: { host: REGISTRY_HOST, username: "ac-secret://s0_c_password", password: "plain" } }
      });

      const secrets = service.derive(document, { sealedEnv: new Set() });

      expect(Object.keys(secrets)).toEqual(["s0_c_password_2"]);
      expect(document.services.web.credentials).toMatchObject({
        username: "ac-secret://s0_c_password",
        password: "ac-secret://s0_c_password_2"
      });
    });

    it("mints names the reference grammar still accepts after avoiding a collision", () => {
      const { service, sdlReferenceService } = setup();
      const document = documentWith({ web: { env: ["A=plain", "B=ac-secret://s0_e0"] } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(sdlReferenceService.validate(document)).toEqual([]);
      expect(Object.keys(secrets).every(name => name.length <= MAX_SDL_REFERENCE_NAME_LENGTH)).toBe(true);
    });
  });

  describe("the positions a caller bounds it to", () => {
    it("takes only the value at a position the caller named", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=one", "B=two"] } });

      const secrets = service.derive(document, { sealedEnv: "every-value", onlyAt: new Set(["/services/web/env/1"]) });

      expect(secrets).toEqual({ s0_e1: "two" });
      expect(document.services.web.env).toEqual(["A=one", "B=ac-secret://s0_e1"]);
    });

    it("leaves a plaintext value in a service the caller did not name", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=one"] }, worker: { env: ["B=two"] } });

      const secrets = service.derive(document, { sealedEnv: "every-value", onlyAt: new Set(["/services/web/env/0"]) });

      expect(secrets).toEqual({ s0_e0: "one" });
      expect(document.services.worker.env).toEqual(["B=two"]);
    });

    it("leaves a registry credential the caller did not name, secret though the position is", () => {
      const { service } = setup();
      const document = documentWith({ web: { credentials: { host: REGISTRY_HOST, username: "u", password: "p" } } });

      const secrets = service.derive(document, { sealedEnv: new Set(), onlyAt: new Set(["/services/web/credentials/password"]) });

      expect(Object.keys(secrets)).toEqual(["s0_c_password"]);
      expect(document.services.web.credentials).toMatchObject({ username: "u" });
    });

    it("takes nothing when the caller names no position at all", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=one"] } });

      expect(service.derive(document, { sealedEnv: "every-value", onlyAt: new Set() })).toEqual({});
      expect(document.services.web.env).toEqual(["A=one"]);
    });

    it("still walks the whole document when the caller names no bound", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: ["A=one"] }, worker: { env: ["B=two"] } });

      expect(service.derive(document, { sealedEnv: "every-value" })).toEqual({ s0_e0: "one", s1_e0: "two" });
    });
  });

  describe("the names it mints", () => {
    it("are names the reference grammar accepts", () => {
      const { service } = setup();
      const document = documentWith({
        web: { env: [`A=${faker.string.alphanumeric(8)}`], credentials: { host: REGISTRY_HOST, username: "u", password: faker.internet.password() } },
        "a-service-name-the-grammar-would-refuse.42": { env: [`B=${faker.string.alphanumeric(8)}`] }
      });

      const secrets = service.derive(document, { sealedEnv: "every-value" });

      expect(Object.keys(secrets)).toHaveLength(4);
      Object.keys(secrets).forEach(name => expect(isSdlReference(`ac-secret://${name}`)).toBe(true));
    });

    it("stay within the longest name the grammar accepts, for a document far larger than one can be", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: Array.from({ length: 5000 }, (_, index) => `SETTING_${index}=v`) } });

      const secrets = service.derive(document, { sealedEnv: "every-value" });
      const longest = Object.keys(secrets).reduce((longestSoFar, name) => Math.max(longestSoFar, name.length), 0);

      expect(Object.keys(secrets)).toHaveLength(5000);
      expect(longest).toBeLessThanOrEqual(MAX_SDL_REFERENCE_NAME_LENGTH);
    });
  });

  describe("what replacing a value with a reference costs the stored document", () => {
    it("leaves an env-heavy document of a realistic size far inside the bound the console stores against", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: Array.from({ length: 200 }, (_, index) => `SETTING_${index}=${faker.string.alphanumeric(48)}`) } });

      service.derive(document, { sealedEnv: "every-value" });

      expect(dump(document, { lineWidth: -1 }).length).toBeLessThan(SDL_MAX_LENGTH / 4);
    });

    it("leaves three thousand entries inside that bound, an order of magnitude past what a deployment carries", () => {
      const { service } = setup();
      const document = documentWith({ web: { env: Array.from({ length: 3000 }, (_, index) => `SETTING_${index}=${faker.string.alphanumeric(6)}`) } });

      service.derive(document, { sealedEnv: "every-value" });

      expect(dump(document, { lineWidth: -1 }).length).toBeLessThan(SDL_MAX_LENGTH);
    });
  });

  it("resolves back to the values it took out after the document has been through yaml and back", () => {
    const { service, sdlReferenceService } = setup();
    const values = [
      "a: b #c |x >y {z} [w] &anchor *alias \"q\" 's'",
      "line\nbreak\ttab",
      "-----BEGIN KEY-----\nMIIBogIBAAJ/\\slash\n-----END KEY-----",
      "  leading and trailing  "
    ];
    const rewritten = documentWith({ web: { env: values.map((value, index) => `V${index}=${value}`) } });

    const secrets = service.derive(rewritten, { sealedEnv: "every-value" });
    const reparsed = yaml.raw<SDLInput>(dump(rewritten, { lineWidth: -1 }));

    expect(sdlReferenceService.substitute(reparsed, { secrets })).toEqual([]);
    expect(reparsed.services.web.env).toEqual(values.map((value, index) => `V${index}=${value}`));
  });

  it("leaves a document that resolves back to the one it was given", () => {
    const { service, sdlReferenceService } = setup();
    const services = {
      web: {
        env: [`API_TOKEN=${faker.string.alphanumeric(24)}`, "INHERITED_FROM_HOST", "EXPLICITLY_EMPTY="],
        credentials: { host: REGISTRY_HOST, email: REGISTRY_EMAIL, username: faker.string.alphanumeric(10), password: faker.internet.password() }
      },
      worker: { env: [`DATABASE_URL=postgres://u:${faker.internet.password()}@h:5432/db?ssl=true&a=b`] }
    };
    const submitted = documentWith(services);
    const rewritten = documentWith(services);

    const secrets = service.derive(rewritten, { sealedEnv: "every-value" });

    expect(sdlReferenceService.substitute(rewritten, { secrets })).toEqual([]);
    expect(rewritten).toEqual(submitted);
  });

  function setup() {
    const sdlReferenceService = new SdlReferenceService();

    return { service: new SdlSecretsDerivationService(sdlReferenceService), sdlReferenceService };
  }

  function documentWith(services: Record<string, Record<string, unknown>>) {
    const names = Object.keys(services);

    return yaml.raw<SDLInput>(
      JSON.stringify({
        version: "2.0",
        services: Object.fromEntries(Object.entries(services).map(([name, overrides]) => [name, { image: IMAGE, ...overrides }])),
        profiles: {
          compute: Object.fromEntries(names.map(name => [name, { resources: { cpu: { units: 0.5 }, memory: { size: "512Mi" } } }])),
          placement: { dcloud: { pricing: Object.fromEntries(names.map(name => [name, { denom: "uakt", amount: 1000 }])) } }
        },
        deployment: Object.fromEntries(names.map(name => [name, { dcloud: { profile: name, count: 1 } }]))
      })
    );
  }

  function sdlSharingOneListBetweenEnvAndArgs(entry: string) {
    return `version: "2.0"\nservices:\n  web:\n    image: ${IMAGE}\n    env: &shared\n      - ${JSON.stringify(entry)}\n    args: *shared\n`;
  }

  function sdlSharingCredentials(password: string) {
    const block = [
      "    credentials: &registry",
      `      host: ${REGISTRY_HOST}`,
      `      username: ${faker.string.alphanumeric(10)}`,
      `      password: ${JSON.stringify(password)}`
    ].join("\n");

    return `version: "2.0"\nservices:\n  web:\n    image: ${IMAGE}\n${block}\n  worker:\n    image: ${IMAGE}\n    credentials: *registry\n`;
  }

  function sdlSharingEnv(entry: string) {
    return `version: "2.0"\nservices:\n  web:\n    image: ${IMAGE}\n    env: &shared\n      - ${JSON.stringify(entry)}\n  worker:\n    image: ${IMAGE}\n    env: *shared\n`;
  }
});
