import { readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import type { SecureVersion } from "node:tls";
import { describe, expect, it, onTestFinished } from "vitest";

import { createKeyServiceDispatcher, type KeyServiceTlsFiles } from "./key-service-dispatcher";

import { createThrowawayCertificate } from "@test/services/throwaway-certificate";

describe(createKeyServiceDispatcher.name, () => {
  it("gives no dispatcher when no file is named", () => {
    expect(createKeyServiceDispatcher({})).toBeUndefined();
  });

  it("gives a dispatcher when only the client certificate and its key are named", () => {
    const { client } = setupCertificates();

    expect(createKeyServiceDispatcher({ clientCertFile: client.certFile, clientKeyFile: client.keyFile })).toBeDefined();
  });

  it("reaches a server that admits only the client whose certificate is named", async () => {
    const { ask, server, client } = await setup();

    const response = await ask({ caFile: server.certFile, clientCertFile: client.certFile, clientKeyFile: client.keyFile });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ admitted: true });
  });

  it("reaches a server that asks for no client certificate with the authorities alone", async () => {
    const { ask, server } = await setup({ admitsAnyClient: true });

    const response = await ask({ caFile: server.certFile });

    expect(response.status).toBe(200);
  });

  it("is turned away when it names no client certificate", async () => {
    const { ask, server } = await setup();

    await expect(ask({ caFile: server.certFile })).rejects.toThrow();
  });

  it("is turned away with a client certificate the server does not know", async () => {
    const { ask, server } = await setup();
    const { client: stranger } = setupCertificates();

    await expect(ask({ caFile: server.certFile, clientCertFile: stranger.certFile, clientKeyFile: stranger.keyFile })).rejects.toThrow();
  });

  it("refuses a server no authority in the file vouches for", async () => {
    const { ask, client } = await setup();
    const { server: anotherServer } = setupCertificates();

    await expect(ask({ caFile: anotherServer.certFile, clientCertFile: client.certFile, clientKeyFile: client.keyFile })).rejects.toMatchObject({
      cause: { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }
    });
  });

  it("refuses a server that speaks nothing newer than TLS 1.2", async () => {
    const { ask, server, client } = await setup({ maxVersion: "TLSv1.2" });

    await expect(ask({ caFile: server.certFile, clientCertFile: client.certFile, clientKeyFile: client.keyFile })).rejects.toMatchObject({
      cause: { code: "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION" }
    });
  });

  function setupCertificates() {
    const server = createThrowawayCertificate("serverAuth");
    const client = createThrowawayCertificate("clientAuth");
    onTestFinished(() => {
      rmSync(server.directory, { recursive: true });
      rmSync(client.directory, { recursive: true });
    });

    return { server, client };
  }

  async function setup(input: { admitsAnyClient?: boolean; maxVersion?: SecureVersion } = {}) {
    const { server, client } = setupCertificates();
    const listening = createServer(
      {
        cert: readFileSync(server.certFile),
        key: readFileSync(server.keyFile),
        ca: [readFileSync(client.certFile)],
        requestCert: !input.admitsAnyClient,
        rejectUnauthorized: !input.admitsAnyClient,
        maxVersion: input.maxVersion
      },
      (_request, response) => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ admitted: true }));
      }
    );
    await new Promise<void>(resolve => listening.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => {
      listening.closeAllConnections();
      listening.close();
    });
    const url = `https://127.0.0.1:${(listening.address() as AddressInfo).port}`;

    return {
      server,
      client,
      ask: (files: KeyServiceTlsFiles) => fetch(url, { dispatcher: createKeyServiceDispatcher(files) } as RequestInit)
    };
  }
});
