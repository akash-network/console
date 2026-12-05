import { mock } from "@akashnetwork/dev-config/test/mock";
import type { protos } from "@google-cloud/kms";
import { afterEach, describe, expect, it } from "bun:test";
import crc32c from "fast-crc32c";
import { compactDecrypt, CompactEncrypt, decodeProtectedHeader } from "jose";
import { constants, generateKeyPairSync, privateDecrypt, randomBytes, randomUUID } from "node:crypto";
import { container } from "tsyringe";

import type { AuthService } from "@src/auth/services/auth.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { SdlSecretsKmsClient } from "@src/deployment/providers/kms.provider";
import { KmsWrappedJweService } from "@src/deployment/services/kms-wrapped-jwe/kms-wrapped-jwe.service";
import type { KmsWrappedJweInstrumentationService } from "@src/deployment/services/kms-wrapped-jwe/kms-wrapped-jwe-instrumentation.service";
import type { SdlSecretsSealingKeyService } from "@src/deployment/services/sdl-secrets-sealing-key/sdl-secrets-sealing-key.service";
import { SdlSecretsUnsealerService } from "@src/deployment/services/sdl-secrets-unsealer/sdl-secrets-unsealer.service";
import { DataKeyRepository } from "@src/secret/repositories/data-key/data-key.repository";
import { DataKeyService, wrapDataKey } from "@src/secret/services/data-key/data-key.service";
import type { DataKeyUnwrapInstrumentationService } from "@src/secret/services/data-key-unwrapper/data-key-unwrap-instrumentation.service";
import { DataKeyUnwrapperService } from "@src/secret/services/data-key-unwrapper/data-key-unwrapper.service";
import type { UserOutput } from "@src/user/repositories";
import { UserRepository } from "@src/user/repositories";
import { SecretCipherService } from "./secret-cipher.service";

import { createTestSdlSecretsKmsTarget } from "@test/mocks/sdl-secrets-kms.mock";
import { seedOrganization } from "@test/seeders/db/organization.seeder";

const KID = "sdl-secrets.v1";
const SDL = 'version: "2.0"\nservices:\n  web:\n    image: nginx\n';

function bindingFor(user: UserOutput, dseq: string) {
  return { sub: user.id, dseq };
}

let lastDseq = 100000;

function newDseq() {
  return (++lastDseq).toString();
}

describe(SecretCipherService.name, () => {
  it("returns the exact values a client sealed after they have been encrypted at rest and decrypted back", async () => {
    const { cipher, openSeal, sealAs, createTestUser, inRequest } = setup();
    const user = await createTestUser();
    const clientSecrets = {
      DB_URL: `postgres://app:${randomUUID()}@db.internal/app`,
      API_TOKEN: randomBytes(20).toString("hex"),
      PRIVATE_KEY: `-----BEGIN KEY-----\nдані: ${randomUUID()} 🔐\n-----END KEY-----\n`,
      EMPTY: ""
    };

    const binding = bindingFor(user, newDseq());
    const roundTripped = await inRequest(user, async () => {
      const opened = await openSeal(await sealAs(user, clientSecrets));
      const stored = await Promise.all(
        Object.entries(opened).map(async ([name, value]) => [name, await cipher.encrypt({ userId: user.id }, value, binding)] as const)
      );

      return Object.fromEntries(
        await Promise.all(stored.map(async ([name, encrypted]) => [name, await cipher.decrypt({ userId: user.id }, encrypted, binding)] as const))
      );
    });

    expect(roundTripped).toEqual(clientSecrets);
  });

  it("records the user's own data key record in every value it stores", async () => {
    const { cipher, createTestUser, inRequest, dataKeyRepository } = setup();
    const user = await createTestUser();

    const binding = bindingFor(user, newDseq());
    const stored = await inRequest(
      user,
      async () => await Promise.all(["a", "b", "c"].map(async value => await cipher.encrypt({ userId: user.id }, value, binding)))
    );
    const dataKey = await dataKeyRepository.findByUserId(user.id);

    expect(stored.map(encrypted => decodeProtectedHeader(encrypted).kid)).toEqual([dataKey!.id, dataKey!.id, dataKey!.id]);
    expect(stored.map(encrypted => decodeProtectedHeader(encrypted).alg)).toEqual(["dir", "dir", "dir"]);
  });

  it("unwraps the data key once for a request that encrypts and decrypts twelve values", async () => {
    const { cipher, createTestUser, inRequest, kmsClient } = setup();
    const user = await createTestUser();
    const values = Array.from({ length: 12 }, (_, index) => `secret-${index}`);

    const binding = bindingFor(user, newDseq());
    const roundTripped = await inRequest(user, async () => {
      const stored = await Promise.all(values.map(async value => await cipher.encrypt({ userId: user.id }, value, binding)));

      return await Promise.all(stored.map(async encrypted => await cipher.decrypt({ userId: user.id }, encrypted, binding)));
    });

    expect(roundTripped).toEqual(values);
    expect(kmsClient.asymmetricDecrypt).toHaveBeenCalledTimes(1);
  });

  it("unwraps the data key again in the request that follows the one that unwrapped it", async () => {
    const { cipher, createTestUser, inRequest, kmsClient } = setup();
    const user = await createTestUser();

    const binding = bindingFor(user, newDseq());
    const encrypted = await inRequest(user, async () => await cipher.encrypt({ userId: user.id }, "value", binding));

    await expect(inRequest(user, async () => await cipher.decrypt({ userId: user.id }, encrypted, binding))).resolves.toBe("value");
    expect(kmsClient.asymmetricDecrypt).toHaveBeenCalledTimes(2);
  });

  it("holds no data key once the request that unwrapped one has ended", async () => {
    const { cipher, createTestUser, inRequest, executionContextService } = setup();
    const user = await createTestUser();

    const heldDuringRequest = await inRequest(user, async () => {
      await cipher.encrypt({ userId: user.id }, "value", bindingFor(user, newDseq()));

      return executionContextService.get("HELD_DATA_KEYS");
    });
    const heldInNextRequest = await inRequest(user, async () => executionContextService.get("HELD_DATA_KEYS"));

    expect(heldDuringRequest?.size).toBe(1);
    expect(heldInNextRequest).toBeUndefined();
  });

  it("refuses to decrypt one user's stored value for another user", async () => {
    const { cipher, createTestUser, inRequest } = setup();
    const [owner, other] = await Promise.all([createTestUser(), createTestUser()]);

    const dseq = newDseq();
    const encryptedForOwner = await inRequest(owner, async () => await cipher.encrypt({ userId: owner.id }, "owner-only", bindingFor(owner, dseq)));

    await expect(inRequest(other, async () => await cipher.decrypt({ userId: other.id }, encryptedForOwner, bindingFor(other, dseq)))).rejects.toMatchObject({
      status: 500
    });
  });

  it("fails authentication when one user's stored value is opened with another user's data key", async () => {
    const { cipher, createTestUser, inRequest, dataKeyOf } = setup();
    const [owner, other] = await Promise.all([createTestUser(), createTestUser()]);

    const encryptedForOwner = await inRequest(owner, async () => await cipher.encrypt({ userId: owner.id }, "owner-only", bindingFor(owner, newDseq())));
    await inRequest(other, async () => await cipher.encrypt({ userId: other.id }, "other-only", bindingFor(other, newDseq())));

    await expect(compactDecrypt(encryptedForOwner, await dataKeyOf(other))).rejects.toMatchObject({ code: "ERR_JWE_DECRYPTION_FAILED" });
    await expect(compactDecrypt(encryptedForOwner, await dataKeyOf(owner))).resolves.toMatchObject({ protectedHeader: { alg: "dir" } });
  });

  it("reads a value back through a service that shares nothing with the one that stored it", async () => {
    const { cipher, buildCipher, createTestUser, inRequest } = setup();
    const user = await createTestUser();

    const binding = bindingFor(user, newDseq());
    const encrypted = await inRequest(user, async () => await cipher.encrypt({ userId: user.id }, "durable", binding));

    await expect(inRequest(user, async () => await buildCipher().decrypt({ userId: user.id }, encrypted, binding))).resolves.toBe("durable");
  });

  it("refuses to open a token moved to another deployment of the same user", async () => {
    const { cipher, createTestUser, inRequest } = setup();
    const user = await createTestUser();
    const [source, destination] = [newDseq(), newDseq()];

    const token = await inRequest(user, async () => await cipher.encrypt({ userId: user.id }, "owner-only", bindingFor(user, source)));

    await expect(inRequest(user, async () => await cipher.decrypt({ userId: user.id }, token, bindingFor(user, destination)))).rejects.toMatchObject({
      status: 500
    });
    await expect(inRequest(user, async () => await cipher.decrypt({ userId: user.id }, token, bindingFor(user, source)))).resolves.toBe("owner-only");
  });

  it("spends no key-service call on a token moved to another deployment of the same user", async () => {
    const { cipher, createTestUser, inRequest, kmsClient } = setup();
    const user = await createTestUser();
    const [source, destination] = [newDseq(), newDseq()];
    const token = await inRequest(user, async () => await cipher.encrypt({ userId: user.id }, "owner-only", bindingFor(user, source)));
    kmsClient.asymmetricDecrypt.mockClear();

    await expect(inRequest(user, async () => await cipher.decrypt({ userId: user.id }, token, bindingFor(user, destination)))).rejects.toThrow();

    expect(kmsClient.asymmetricDecrypt).not.toHaveBeenCalled();
  });

  it("cannot have its deployment rewritten in place, because the header authenticates the ciphertext", async () => {
    const { cipher, createTestUser, inRequest } = setup();
    const user = await createTestUser();
    const [source, destination] = [newDseq(), newDseq()];
    const token = await inRequest(user, async () => await cipher.encrypt({ userId: user.id }, "owner-only", bindingFor(user, source)));

    const [header, ...rest] = token.split(".");
    const rewritten = { ...(JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as object), dseq: destination };
    const forged = [Buffer.from(JSON.stringify(rewritten)).toString("base64url"), ...rest].join(".");

    await expect(inRequest(user, async () => await cipher.decrypt({ userId: user.id }, forged, bindingFor(user, destination)))).rejects.toMatchObject({
      status: 500
    });
  });

  it("names the owner and the deployment in every token it writes", async () => {
    const { cipher, createTestUser, inRequest, dataKeyRepository } = setup();
    const user = await createTestUser();
    const dseq = newDseq();

    const token = await inRequest(user, async () => await cipher.encrypt({ userId: user.id }, "value", bindingFor(user, dseq)));
    const dataKey = await dataKeyRepository.findByUserId(user.id);

    expect(decodeProtectedHeader(token)).toEqual({ sub: user.id, dseq, alg: "dir", enc: "A256GCM", kid: dataKey!.id });
  });

  it("opens a value sealed under a key retired since, and seals new values under the replacement", async () => {
    const { cipher, createTestUser, inRequest, dataKeyRepository, kmsClient } = setup();
    const user = await createTestUser();
    const binding = bindingFor(user, newDseq());
    const sealedBeforeRekey = await inRequest(user, async () => await cipher.encrypt({ userId: user.id }, "old-value", binding));
    const retired = (await dataKeyRepository.findByUserId(user.id))!;
    await dataKeyRepository.updateById(retired.id, { retiredAt: new Date() });
    kmsClient.asymmetricDecrypt.mockClear();

    const [opened, sealedAfterRekey] = await inRequest(user, async () => [
      await cipher.decrypt({ userId: user.id }, sealedBeforeRekey, binding),
      await cipher.encrypt({ userId: user.id }, "new-value", binding)
    ]);

    expect(opened).toBe("old-value");
    const replacement = (await dataKeyRepository.findByUserId(user.id))!;
    expect(replacement.id).not.toBe(retired.id);
    expect(decodeProtectedHeader(sealedAfterRekey).kid).toBe(replacement.id);
    expect(kmsClient.asymmetricDecrypt).toHaveBeenCalledTimes(2);
  });

  it("refuses to open one user's value under their retired key for another user", async () => {
    const { cipher, createTestUser, inRequest, dataKeyRepository } = setup();
    const [owner, other] = await Promise.all([createTestUser(), createTestUser()]);
    const dseq = newDseq();
    const sealedForOwner = await inRequest(owner, async () => await cipher.encrypt({ userId: owner.id }, "owner-only", bindingFor(owner, dseq)));
    const ownersKey = (await dataKeyRepository.findByUserId(owner.id))!;
    await dataKeyRepository.updateById(ownersKey.id, { retiredAt: new Date() });

    await expect(inRequest(other, async () => await cipher.decrypt({ userId: other.id }, sealedForOwner, bindingFor(other, dseq)))).rejects.toMatchObject({
      status: 500
    });
  });

  it("creates the data key row on first use for a user that never had one", async () => {
    const { cipher, createTestUser, inRequest, dataKeyRepository } = setup();
    const user = await createTestUser();

    expect(await dataKeyRepository.findByUserId(user.id)).toBeUndefined();

    await inRequest(user, async () => await cipher.encrypt({ userId: user.id }, "value", bindingFor(user, newDseq())));

    expect(await dataKeyRepository.findByUserId(user.id)).toMatchObject({ userId: user.id, wrappedByKid: KID });
  });

  describe("a value sealed under a team's data key", () => {
    it("opens for the team that holds the key", async () => {
      const { cipher, createTestUser, inRequest, sealUnderTeamKey } = setup();
      const [member, team] = await Promise.all([createTestUser(), seedOrganization()]);
      const binding = { org: team.id, dseq: newDseq() };
      const sealed = await sealUnderTeamKey(team.id, "team-value", binding);

      await expect(inRequest(member, async () => await cipher.decrypt({ organizationId: team.id }, sealed, binding))).resolves.toBe("team-value");
    });

    it("opens for no other team and for no member's own key", async () => {
      const { cipher, createTestUser, inRequest, sealUnderTeamKey } = setup();
      const [member, team, otherTeam] = await Promise.all([createTestUser(), seedOrganization(), seedOrganization()]);
      const dseq = newDseq();
      const sealed = await sealUnderTeamKey(team.id, "team-value", { org: team.id, dseq });
      await sealUnderTeamKey(otherTeam.id, "other-value", { org: otherTeam.id, dseq });
      await inRequest(member, async () => await cipher.encrypt({ userId: member.id }, "member-value", bindingFor(member, dseq)));

      await expect(
        inRequest(member, async () => await cipher.decrypt({ organizationId: otherTeam.id }, sealed, { org: otherTeam.id, dseq }))
      ).rejects.toMatchObject({ status: 500 });
      await expect(inRequest(member, async () => await cipher.decrypt({ userId: member.id }, sealed, { org: team.id, dseq }))).rejects.toMatchObject({
        status: 500
      });
    });

    it("opens under a team key retired since", async () => {
      const { cipher, createTestUser, inRequest, sealUnderTeamKey, dataKeyRepository } = setup();
      const [member, team] = await Promise.all([createTestUser(), seedOrganization()]);
      const binding = { org: team.id, dseq: newDseq() };
      const sealed = await sealUnderTeamKey(team.id, "team-value", binding);
      await dataKeyRepository.updateById(decodeProtectedHeader(sealed).kid as string, { retiredAt: new Date() });

      await expect(inRequest(member, async () => await cipher.decrypt({ organizationId: team.id }, sealed, binding))).resolves.toBe("team-value");
    });

    it("creates no key for a team while opening one of its values", async () => {
      const { cipher, createTestUser, inRequest, sealUnderTeamKey, dataKeyRepository } = setup();
      const [member, team, keylessTeam] = await Promise.all([createTestUser(), seedOrganization(), seedOrganization()]);
      const dseq = newDseq();
      const sealed = await sealUnderTeamKey(team.id, "team-value", { org: team.id, dseq });

      await expect(
        inRequest(member, async () => await cipher.decrypt({ organizationId: keylessTeam.id }, sealed, { org: keylessTeam.id, dseq }))
      ).rejects.toMatchObject({ status: 500 });
      expect(await dataKeyRepository.findActiveOf({ organizationId: keylessTeam.id })).toBeUndefined();
    });
  });

  const pendingCleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(pendingCleanups.splice(0).map(async runCleanup => await runCleanup()));
  });

  function setup() {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
    const { n, e } = publicKey.export({ format: "jwk" });
    const sealingKeyService = mock<SdlSecretsSealingKeyService>();
    sealingKeyService.peekSealingKey.mockReturnValue({ kid: KID, publicKey, jwk: { kty: "RSA", n: n!, e: e!, use: "enc", alg: "RSA-OAEP-256" } });

    const kmsClient = mock<SdlSecretsKmsClient>();
    kmsClient.asymmetricDecrypt.mockImplementation(async request => {
      const plaintext = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(request.ciphertext));

      return [
        {
          plaintext,
          plaintextCrc32c: { value: String(crc32c.calculate(plaintext)) },
          verifiedCiphertextCrc32c: true
        } satisfies protos.google.cloud.kms.v1.IAsymmetricDecryptResponse
      ];
    });

    const createLogger: CreateLogger = () => mock<ReturnType<CreateLogger>>();
    const kmsTarget = createTestSdlSecretsKmsTarget({ client: kmsClient });
    const wrappedJweService = new KmsWrappedJweService(kmsTarget, mock<KmsWrappedJweInstrumentationService>());
    const dataKeyRepository = container.resolve(DataKeyRepository);
    const userRepository = container.resolve(UserRepository);
    const executionContextService = container.resolve(ExecutionContextService);
    const dataKeyService = new DataKeyService(dataKeyRepository, sealingKeyService, createLogger);
    const authService = mock<AuthService>();

    const buildCipher = () =>
      new SecretCipherService(
        new DataKeyUnwrapperService(
          dataKeyService,
          executionContextService,
          wrappedJweService,
          mock<DataKeyUnwrapInstrumentationService>(),
          kmsTarget,
          createLogger
        ),
        createLogger
      );

    const unsealer = new SdlSecretsUnsealerService(kmsTarget, wrappedJweService, authService, createLogger);
    const createdUserIds: string[] = [];

    pendingCleanups.push(async () => {
      if (createdUserIds.length > 0) {
        await userRepository.deleteById(createdUserIds);
      }
    });

    async function createTestUser() {
      const user = await userRepository.create({});
      createdUserIds.push(user.id);

      return user;
    }

    const sealAs = async (user: UserOutput, secrets: Record<string, string>) =>
      await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(secrets)))
        .setProtectedHeader({ alg: "RSA-OAEP-256", enc: "A256GCM", kid: KID, sub: user.id, exp: Math.floor(Date.now() / 1000) + 300 } as never)
        .encrypt(publicKey);

    const openSeal = async (seal: string) => await unsealer.open({ seal, sdl: SDL });

    const inRequest = <R>(user: UserOutput, cb: () => Promise<R>) =>
      executionContextService.runWithContext(async () => {
        authService.currentUser = user;

        return await cb();
      });

    const dataKeyOf = async (user: UserOutput) => {
      const dataKey = await dataKeyRepository.findByUserId(user.id);

      return Buffer.from((await compactDecrypt(dataKey!.wrappedKey, privateKey)).plaintext);
    };

    const sealUnderTeamKey = async (organizationId: string, value: string, binding: Record<string, string>) => {
      const teamKey = await dataKeyRepository.create({ organizationId, ...(await wrapDataKey(sealingKeyService.peekSealingKey()!)) });
      const key = (await compactDecrypt(teamKey.wrappedKey, privateKey)).plaintext;

      return await new CompactEncrypt(new TextEncoder().encode(value))
        .setProtectedHeader({ ...binding, alg: "dir", enc: "A256GCM", kid: teamKey.id })
        .encrypt(key);
    };

    return {
      cipher: buildCipher(),
      buildCipher,
      openSeal,
      sealAs,
      createTestUser,
      inRequest,
      kmsClient,
      executionContextService,
      dataKeyRepository,
      dataKeyOf,
      sealUnderTeamKey
    };
  }
});
