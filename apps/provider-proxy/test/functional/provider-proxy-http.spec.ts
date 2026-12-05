import { JwtTokenManager } from "@akashnetwork/chain-sdk";
import { Secp256k1HdWallet } from "@cosmjs/amino";
import { fromBech32, toBech32 } from "@cosmjs/encoding";
import { afterEach, describe, expect, it, vi } from "bun:test";
import type { IncomingMessage, ServerResponse } from "http";
import { setTimeout as wait } from "timers/promises";
import type { TLSSocket } from "tls";

import { createX509CertPair } from "../seeders/createX509CertPair";
import { generateBech32, registerProviderHost, startChainApiServer, stopChainAPIServer } from "../setup/chainApiServer";
import { startProviderInventoryApiServer, stopProviderInventoryApiServer } from "../setup/providerInventoryApiServer";
import { startProviderServer, stopProviderServer } from "../setup/providerServer";
import { request } from "../setup/proxyServer";
import { startServer, stopServer } from "../setup/proxyServer";

describe("Provider HTTP proxy", () => {
  const ONE_HOUR = 60 * 60 * 1000;

  afterEach(async () => {
    await Promise.all([stopServer(), stopProviderServer(), stopChainAPIServer(), stopProviderInventoryApiServer()]);
  });

  it("exposes /status endpoint", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });
    const chainServer = await startChainApiServer([validCertPair.cert]);

    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/status");
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body).toEqual({
      eventStreaming: expect.any(String),
      logDownload: expect.any(String),
      logStreaming: expect.any(String),
      openClientWebSocketCount: expect.any(Number),
      shell: expect.any(String),
      totalRequestCount: expect.any(Number),
      totalTransferred: expect.any(String),
      version: "0.0.0-local"
    });
  });

  it("proxies request if provider uses self-signed certificate which is available on chain", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });

    const chainServer = await startChainApiServer([validCertPair.cert]);
    const { providerUrl } = await startProviderServer({ certPair: validCertPair });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/200.txt`,
        providerAddress
      })
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain");

    const body = await response.text();
    expect(body).toBe("Hello, World!");
  });

  it("proxies headers from remote provider host", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });

    const chainServer = await startChainApiServer([validCertPair.cert]);
    const { providerUrl } = await startProviderServer({ certPair: validCertPair });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/headers.json`,
        providerAddress
      })
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("x-custom-header")).toBe("test");

    const body = await response.text();
    expect(body).toBe(JSON.stringify({ ok: true }));
  });

  it("does not pass cookie, site-data or transport-security headers from the provider host through", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });
    const chainServer = await startChainApiServer([validCertPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/session.json"(_, res) {
          res.writeHead(200, "OK", {
            "Content-Type": "application/json",
            "Set-Cookie": ["first=1; Path=/", "second=2; Path=/"],
            "Clear-Site-Data": '"cookies", "storage"',
            "Strict-Transport-Security": "max-age=0",
            "X-Custom-Header": "test"
          });
          res.end(JSON.stringify({ ok: true }));
        }
      }
    });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({ method: "GET", url: `${providerUrl}/session.json`, providerAddress })
    });

    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(response.headers.get("clear-site-data")).toBeNull();
    expect(response.headers.get("strict-transport-security")).toBeNull();
    expect(response.headers.get("x-custom-header")).toBe("test");
  });

  it("can work without chain API by using cached certificates", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });

    const chainServer = await startChainApiServer([validCertPair.cert]);
    const { providerUrl } = await startProviderServer({ certPair: validCertPair });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/200.txt`,
        providerAddress
      })
    });
    await chainServer.close();

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/200.txt`,
        providerAddress
      })
    });

    expect(response.status).toBe(200);

    const body = await response.text();
    expect(body).toBe("Hello, World!");
  });

  it("responds with 495 error if certificate is not on chain", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });

    const chainServer = await startChainApiServer([
      (
        await createX509CertPair({
          commonName: providerAddress,
          validFrom: new Date(Date.now() + ONE_HOUR),
          serialNumber: Date.now().toString()
        })
      ).cert
    ]);
    const { providerUrl } = await startProviderServer({ certPair: validCertPair });
    const requestProvider = () =>
      request("/", {
        method: "POST",
        body: JSON.stringify({
          method: "GET",
          url: `${providerUrl}/200.txt`,
          providerAddress
        })
      });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    let response = await requestProvider();
    expect(response.status).toBe(495);

    let body = await response.text();
    expect(body).toContain("unknownCertificate");

    response = await requestProvider();
    expect(response.status).toBe(495);

    body = await response.text();
    expect(body).toContain("unknownCertificate");
  });

  it("sends neither the token nor the body to a provider whose certificate is not on chain", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });
    const chainServer = await startChainApiServer([]);
    const receivedByProvider = vi.fn();
    const { providerUrl } = await startProviderServer({
      certPair,
      handlers: {
        "/deployment/1/manifest"(req, res) {
          receivedByProvider(req.headers);
          res.end();
        }
      }
    });
    await startServer({ REST_API_NODE_URL: chainServer.url });
    const wallet = await Secp256k1HdWallet.generate(24, { prefix: "akash" });
    const token = await new JwtTokenManager(wallet).generateToken({
      iss: (await wallet.getAccounts())[0].address,
      exp: Math.floor(Date.now() / 1000) + 3600,
      iat: Math.floor(Date.now() / 1000),
      version: "v1",
      leases: { access: "full" }
    });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "PUT",
        url: `${providerUrl}/deployment/1/manifest`,
        providerAddress,
        body: JSON.stringify([{ name: "web" }]),
        auth: { type: "jwt", token }
      })
    });

    expect(response.status).toBe(495);
    expect(await response.text()).toContain("unknownCertificate");
    expect(receivedByProvider).not.toHaveBeenCalled();
  });

  it("responds with 495 instead of hanging when chain never answers the certificate lookup", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });
    const chainServer = await startChainApiServer([validCertPair.cert], {
      interceptRequest(req) {
        return !!req.url?.includes("/akash/cert/");
      }
    });
    const { providerUrl } = await startProviderServer({ certPair: validCertPair });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({ method: "GET", url: `${providerUrl}/200.txt`, providerAddress })
    });

    expect(response.status).toBe(495);
    expect(await response.text()).toContain("unknownCertificate");
  });

  it("responds with 495 error if server uses invalid certificate", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress,
      validFrom: new Date(Date.now() - 24 * ONE_HOUR),
      validTo: new Date(Date.now() - ONE_HOUR)
    });

    const chainServer = await startChainApiServer([
      (await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() + ONE_HOUR) })).cert,
      validCertPair.cert
    ]);
    const { providerUrl } = await startProviderServer({ certPair: validCertPair });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const requestProvider = () =>
      request("/", {
        method: "POST",
        body: JSON.stringify({
          method: "GET",
          url: `${providerUrl}/200.txt`,
          providerAddress
        })
      });

    let response = await requestProvider();

    expect(response.status).toBe(495);

    let body = await response.text();
    expect(body).toContain("expired");

    response = await requestProvider();
    expect(response.status).toBe(495);

    body = await response.text();
    expect(body).toContain("expired");
  });

  it("returns 400 for invalid client certificate", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });

    const chainServer = await startChainApiServer([validCertPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair: validCertPair
    });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/200.txt`,
        providerAddress,
        auth: {
          type: "mtls",
          certPem: "-----BEGIN CERTIFICATE-----\r\ninvalid  certificate\r\n-----END CERTIFICATE-----\r\n",
          keyPem: "-----BEGIN PRIVATE KEY-----\r\ninvalid private key\r\n-----END PRIVATE KEY-----\r\n"
        }
      })
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          issues: expect.arrayContaining([
            expect.objectContaining({
              code: "custom",
              path: ["auth", "certPem"],
              params: {
                reason: "invalid"
              }
            })
          ])
        })
      })
    );
  });

  it("returns 400 for a client private key that cannot be read", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });
    const clientCertPair = await createX509CertPair({ commonName: generateBech32(), validFrom: new Date(Date.now() - ONE_HOUR) });

    const chainServer = await startChainApiServer([validCertPair.cert]);
    const { providerUrl } = await startProviderServer({ certPair: validCertPair, requireClientCertificate: true });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/200.txt`,
        providerAddress,
        auth: {
          type: "mtls",
          certPem: clientCertPair.cert.toString(),
          keyPem: clientCertPair.key.replaceAll(/\r?\n/g, "\\n")
        }
      })
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          issues: [
            expect.objectContaining({
              code: "custom",
              path: ["auth", "keyPem"],
              params: {
                reason: "invalid"
              }
            })
          ]
        })
      })
    );
  });

  it("returns 400 for a client private key that belongs to another certificate", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });
    const clientCertPair = await createX509CertPair({ commonName: generateBech32(), validFrom: new Date(Date.now() - ONE_HOUR) });
    const anotherClientCertPair = await createX509CertPair({ commonName: generateBech32(), validFrom: new Date(Date.now() - ONE_HOUR) });

    const chainServer = await startChainApiServer([validCertPair.cert]);
    const { providerUrl } = await startProviderServer({ certPair: validCertPair, requireClientCertificate: true });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/200.txt`,
        providerAddress,
        auth: {
          type: "mtls",
          certPem: clientCertPair.cert.toString(),
          keyPem: anotherClientCertPair.key
        }
      })
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          issues: [
            expect.objectContaining({
              code: "custom",
              path: ["auth", "keyPem"],
              params: {
                reason: "mismatch"
              }
            })
          ]
        })
      })
    );
  });

  it("retries fetching chain certificates if chain API is unavailable", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress
    });

    const { providerUrl } = await startProviderServer({ certPair: validCertPair });
    // start server early to reserve port
    const chainServer = await startChainApiServer([validCertPair.cert]);
    await chainServer.close();

    await startServer({ REST_API_NODE_URL: chainServer.url });

    const responsePromise = request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/200.txt`,
        providerAddress
      })
    });
    await wait(200); // intentional delay to ensure retry logic works
    const chainServerUrl = new URL(chainServer.url);
    await startChainApiServer([validCertPair.cert], { port: Number(chainServerUrl.port) });

    const response = await responsePromise;

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toBe("Hello, World!");
  });

  it("retries if chain API responds with 5xx request", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress
    });

    const { providerUrl } = await startProviderServer({ certPair: validCertPair });
    let isRespondedWith502 = false;
    const chainServer = await startChainApiServer([validCertPair.cert], {
      interceptRequest(req, res) {
        if (isRespondedWith502) return false;
        isRespondedWith502 = true;
        res.writeHead(502, { Connection: "close" });
        res.end();
        return true;
      }
    });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/200.txt`,
        providerAddress
      })
    });

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toBe("Hello, World!");
  });

  it("retries on provider host returning 5xx", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress
    });

    let returned5xx = false;
    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/5xx-once"(_, res) {
          if (!returned5xx) {
            returned5xx = true;
            res.writeHead(502);
            res.end();
            return;
          }

          res.writeHead(200, "OK", { "Content-Type": "text/plain" });
          res.end("Success");
        }
      }
    });
    const chainServer = await startChainApiServer([validCertPair.cert]);
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/5xx-once`,
        providerAddress
      })
    });

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toBe("Success");
  });

  it("retries on provider host being slow", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress
    });

    let wasSlow = false;
    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/slow-once"(_, res) {
          if (!wasSlow) {
            wasSlow = true;
            const timeout = setTimeout(() => {
              clearSlowTimer();
              res.writeHead(200);
              res.end("Slow");
            }, 1000);
            const clearSlowTimer = () => clearTimeout(timeout);
            return clearSlowTimer;
          }

          res.writeHead(200, "OK", { "Content-Type": "text/plain" });
          res.end("Fast");
        }
      }
    });
    const chainServer = await startChainApiServer([validCertPair.cert]);
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/slow-once`,
        providerAddress,
        timeout: 200
      })
    });

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toBe("Fast");
  });

  it("responds with 503 if provider returns 500 error", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress
    });

    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/500"(_, res) {
          res.writeHead(500);
          res.end("Internal Server Error");
        }
      }
    });
    const chainServer = await startChainApiServer([validCertPair.cert]);
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/500`,
        providerAddress
      })
    });

    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toEqual(`Provider ${providerUrl} is temporarily unavailable`);
  });

  it("responds with 502 if provider host is not reachable", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress
    });

    const chainServer = await startChainApiServer([validCertPair.cert]);
    await startServer({ REST_API_NODE_URL: chainServer.url });
    const providerUrl = `https://some-unknown-host-${Date.now()}.com/200`;
    registerProviderHost(providerAddress, new URL(providerUrl).origin);

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: providerUrl,
        providerAddress,
        timeout: 100
      })
    });

    expect(response.status).toBe(502);
    const body = await response.text();
    expect(body).toBe(`Provider ${new URL(providerUrl).origin} is temporarily unavailable`);
  });

  it("does not short-circuit a provider that answers with an error", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress });

    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/500"(_, res) {
          res.writeHead(500);
          res.end("Internal Server Error");
        }
      }
    });
    const chainServer = await startChainApiServer([validCertPair.cert]);
    await startServer({ REST_API_NODE_URL: chainServer.url, PROVIDER_UNREACHABLE_FAILURE_THRESHOLD: 1 });
    const dial = () =>
      request("/", {
        method: "POST",
        body: JSON.stringify({ method: "GET", url: `${providerUrl}/500`, providerAddress })
      });

    await dial();

    expect((await dial()).status).toBe(503);
  });

  it("stops re-dialing a provider that already hung up on this request", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress });
    let dials = 0;

    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/hangs-up"(req) {
          dials += 1;
          req.destroy();
        }
      }
    });
    const chainServer = await startChainApiServer([validCertPair.cert]);
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({ method: "GET", url: `${providerUrl}/hangs-up`, providerAddress })
    });

    expect(response.status).toBe(502);
    expect(dials).toBe(2);
  });

  it("stops re-dialing a provider that accepts the connection and never answers", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress });
    let dials = 0;

    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/never-answers"() {
          dials += 1;
        }
      }
    });
    const chainServer = await startChainApiServer([validCertPair.cert]);
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({ method: "GET", url: `${providerUrl}/never-answers`, providerAddress, timeout: 500 })
    });

    expect(response.status).toBe(502);
    expect(dials).toBe(2);
  });

  it("stops re-dialing a provider that trickles bytes without ever answering", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress });
    let dials = 0;

    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/trickles"(_, res) {
          dials += 1;
          const answer = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok";
          let sent = 0;
          const trickle = setInterval(() => {
            if (sent >= answer.length) return clearInterval(trickle);
            res.socket?.write(answer[sent++]);
          }, 50);
          return () => clearInterval(trickle);
        }
      }
    });
    const chainServer = await startChainApiServer([validCertPair.cert]);
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({ method: "GET", url: `${providerUrl}/trickles`, providerAddress, timeout: 300 })
    });

    expect(response.status).toBe(502);
    expect(dials).toBe(2);
  });

  it("responds with 502 if provider host hangs up connection", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress
    });

    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/hangs-up"(req) {
          req.destroy();
        }
      }
    });
    const chainServer = await startChainApiServer([validCertPair.cert]);
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/hangs-up`,
        providerAddress
      })
    });

    expect(response.status).toBe(502);
    const body = await response.text();
    expect(body).toBe(`Provider ${providerUrl} is temporarily unavailable`);
  });

  it("responds with 400 if client certificate is expired", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress
    });
    const invalidClientCertPair = await createX509CertPair({
      commonName: generateBech32(),
      validFrom: new Date(Date.now() - 2 * ONE_HOUR),
      validTo: new Date(Date.now() - ONE_HOUR)
    });

    const { providerUrl } = await startProviderServer({
      certPair: validCertPair
    });
    const chainServer = await startChainApiServer([invalidClientCertPair.cert]);
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/200.txt`,
        providerAddress,
        auth: {
          type: "mtls",
          certPem: invalidClientCertPair.cert.toString(),
          keyPem: invalidClientCertPair.key
        }
      })
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          issues: expect.arrayContaining([
            expect.objectContaining({
              code: "custom",
              path: ["auth", "certPem"],
              params: {
                reason: "expired"
              }
            })
          ])
        })
      })
    );
  });

  it("aborts request if client closes connection before response is received", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress
    });
    const chainServer = await startChainApiServer([validCertPair.cert]);

    const providerStreamingBegun = Promise.withResolvers<void>();
    const providerResponseEnded = vi.fn();
    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/long-response"(_, res) {
          res.writeHead(200);
          res.write("Hello");
          providerStreamingBegun.resolve();

          const timerId = setTimeout(() => {
            providerResponseEnded();
            res.end("World!");
          }, 500);

          return () => clearTimeout(timerId);
        }
      }
    });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const requestController = new AbortController();
    const responsePromise = request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/long-response`,
        providerAddress,
        auth: {
          type: "mtls",
          certPem: validCertPair.cert.toString(),
          keyPem: validCertPair.key
        }
      }),
      signal: requestController.signal
    }).catch(error => ({ error }));

    await providerStreamingBegun.promise;
    await wait(200); // wait for certificate validation to complete
    requestController.abort();
    await responsePromise;

    expect(providerResponseEnded).not.toHaveBeenCalled();
  });

  it("does not crash if client closes connection after reading response", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({
      commonName: providerAddress
    });
    const chainServer = await startChainApiServer([validCertPair.cert]);

    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      handlers: {
        "/long-response"(_, res) {
          res.writeHead(200);
          res.write("Hello");

          const timerId = setTimeout(() => {
            res.end("World!");
          }, 500);

          return () => clearTimeout(timerId);
        }
      }
    });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const requestController = new AbortController();
    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/long-response`,
        providerAddress,
        auth: {
          type: "mtls",
          certPem: validCertPair.cert.toString(),
          keyPem: validCertPair.key
        }
      }),
      signal: requestController.signal
    });

    const chunk = await response.body?.getReader().read();
    expect(new TextDecoder().decode(chunk?.value)).toBe("Hello");

    requestController.abort();
  });

  it("supports mtls authentication", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });
    const clientCertPair = await createX509CertPair({ commonName: generateBech32() });

    const chainServer = await startChainApiServer([validCertPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      requireClientCertificate: true,
      handlers: {
        "/auth"(req, res) {
          const clientCert = (req.socket as TLSSocket).getPeerCertificate();
          res.writeHead(200, "OK", { "Content-Type": "application/json" });
          res.end(JSON.stringify({ authenticated: !!clientCert }));
        }
      }
    });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/auth`,
        providerAddress,
        auth: {
          type: "mtls",
          certPem: clientCertPair.cert.toString(),
          keyPem: clientCertPair.key
        }
      })
    });

    const body = await response.json();
    expect(body).toEqual({ authenticated: true });

    const invalidResponse = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/auth`,
        providerAddress,
        auth: {
          type: "mtls",
          certPem: "asdasdasd",
          keyPem: "asdasd"
        }
      })
    });

    expect(invalidResponse.status).toBe(400);
    const invalidBody = await invalidResponse.json();
    expect(invalidBody).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          issues: expect.arrayContaining([
            expect.objectContaining({
              code: "custom",
              path: ["auth", "certPem"],
              params: {
                reason: "invalid"
              }
            })
          ])
        })
      })
    );
  });

  it("supports jwt authentication", async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });

    const chainServer = await startChainApiServer([validCertPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      requireClientCertificate: true,
      handlers: {
        "/auth"(req, res) {
          res.writeHead(200, "OK", { "Content-Type": "application/json" });
          res.end(JSON.stringify({ token: req.headers.authorization }));
        }
      }
    });
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const wallet = await Secp256k1HdWallet.generate(24, { prefix: "akash" });
    const tokenManager = new JwtTokenManager(wallet);
    const token = await tokenManager.generateToken({
      iss: (await wallet.getAccounts())[0].address,
      exp: Math.floor(Date.now() / 1000) + 3600,
      iat: Math.floor(Date.now() / 1000),
      version: "v1",
      leases: { access: "full" }
    });
    const response = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/auth`,
        providerAddress,
        auth: {
          type: "jwt",
          token
        }
      })
    });

    const body = await response.json();
    expect(body).toEqual({ token: `Bearer ${token}` });

    const invalidResponse = await request("/", {
      method: "POST",
      body: JSON.stringify({
        method: "GET",
        url: `${providerUrl}/auth`,
        providerAddress,
        auth: {
          type: "jwt",
          token: "testst"
        }
      })
    });

    expect(invalidResponse.status).toBe(400);
    const invalidBody = await invalidResponse.json();
    expect(invalidBody).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          issues: expect.arrayContaining([
            expect.objectContaining({
              code: "custom",
              path: ["auth", "token"],
              params: {
                errors: ["Invalid token"]
              }
            })
          ])
        })
      })
    );
  });

  it.each([
    ["no body", "/", undefined],
    ["the request fields in the query string", `/?method=GET&url=https://example.com/&providerAddress=${generateBech32()}`, undefined],
    ["a plain text body", "/", JSON.stringify({ method: "GET", url: "https://example.com/", providerAddress: generateBech32() })]
  ])("returns 400 for a request with %s instead of a JSON body", async (_label, path, body) => {
    const chainServer = await startChainApiServer([]);
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request(path, { method: "POST", body, headers: { "Content-type": "text/plain" } });

    expect(response.status).toBe(400);
  });

  it.each([
    ["an empty", ""],
    ["a truncated", '{"method":"GET","url":"https://example.com/"']
  ])("returns 400 for a request with %s JSON body", async (_label, body) => {
    const chainServer = await startChainApiServer([]);
    await startServer({ REST_API_NODE_URL: chainServer.url });

    const response = await request("/", { method: "POST", body });

    expect(response.status).toBe(400);
  });

  describe("checks the target URL against the host the provider registered on chain", () => {
    it("returns 400 without connecting when the URL is not the provider's registered host", async () => {
      const providerAddress = generateBech32();
      const validCertPair = await createX509CertPair({ commonName: providerAddress });
      const chainServer = await startChainApiServer([validCertPair.cert]);
      const handleRequest = vi.fn((_, res) => res.end("Hello, World!"));
      const { providerUrl } = await startProviderServer({ certPair: validCertPair, handlers: { "/200.txt": handleRequest } });
      registerProviderHost(providerAddress, "https://provider.example.com:8443");
      await startServer({ REST_API_NODE_URL: chainServer.url });

      const response = await request("/", {
        method: "POST",
        body: JSON.stringify({ method: "GET", url: `${providerUrl}/200.txt`, providerAddress })
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: { code: "custom", issues: [{ path: ["url"], params: { reason: "invalid" } }] } });
      expect(handleRequest).not.toHaveBeenCalled();
    });

    it("returns 400 without connecting when the provider is not registered on chain", async () => {
      const providerAddress = generateBech32();
      const validCertPair = await createX509CertPair({ commonName: providerAddress });
      const chainServer = await startChainApiServer([validCertPair.cert]);
      const handleRequest = vi.fn((_, res) => res.end("Hello, World!"));
      const { providerUrl } = await startProviderServer({ certPair: validCertPair, handlers: { "/200.txt": handleRequest } });
      await startServer({ REST_API_NODE_URL: chainServer.url });

      const response = await request("/", {
        method: "POST",
        body: JSON.stringify({ method: "GET", url: `${providerUrl}/200.txt`, providerAddress: generateBech32() })
      });

      expect(response.status).toBe(400);
      expect(handleRequest).not.toHaveBeenCalled();
    });

    it("returns 400 without asking chain when the provider address is not an akash address", async () => {
      const providerAddress = toBech32("../../x?", fromBech32(generateBech32()).data);
      const interceptRequest = vi.fn(() => false);
      const chainServer = await startChainApiServer([], { interceptRequest });
      await startServer({ REST_API_NODE_URL: chainServer.url });

      const response = await request("/", {
        method: "POST",
        body: JSON.stringify({ method: "GET", url: "https://provider.example.com:8443/status", providerAddress })
      });

      expect(response.status).toBe(400);
      expect(interceptRequest).not.toHaveBeenCalled();
    });

    it("returns 400 without connecting when an oversized provider address would make the chain lookup fail", async () => {
      const providerAddress = toBech32("akash", new Uint8Array(4000), Infinity);
      const validCertPair = await createX509CertPair({ commonName: generateBech32() });
      const interceptRequest = vi.fn(failProviderLookup);
      const chainServer = await startChainApiServer([validCertPair.cert], { interceptRequest });
      const handleRequest = vi.fn((_, res) => res.end("Hello, World!"));
      const { providerUrl } = await startProviderServer({ certPair: validCertPair, handlers: { "/200.txt": handleRequest } });
      await startServer({ REST_API_NODE_URL: chainServer.url });

      const response = await request("/", {
        method: "POST",
        body: JSON.stringify({ method: "GET", url: `${providerUrl}/200.txt`, providerAddress })
      });

      expect(response.status).toBe(400);
      expect(interceptRequest).not.toHaveBeenCalled();
      expect(handleRequest).not.toHaveBeenCalled();
    });

    it("proxies to a provider it has not looked up yet while chain cannot be queried", async () => {
      const providerAddress = generateBech32();
      const validCertPair = await createX509CertPair({ commonName: providerAddress });
      const chainServer = await startChainApiServer([validCertPair.cert], { interceptRequest: failProviderLookup });
      const { providerUrl } = await startProviderServer({ certPair: validCertPair });
      await startServer({ REST_API_NODE_URL: chainServer.url });

      const response = await request("/", {
        method: "POST",
        body: JSON.stringify({ method: "GET", url: `${providerUrl}/200.txt`, providerAddress })
      });

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("Hello, World!");
    });

    it("returns 400 without connecting when chain cannot be queried and the provider inventory has another host on record", async () => {
      const providerAddress = generateBech32();
      const validCertPair = await createX509CertPair({ commonName: providerAddress });
      const chainServer = await startChainApiServer([validCertPair.cert], { interceptRequest: failProviderLookup });
      const inventoryServer = await startProviderInventoryApiServer({ [providerAddress]: "https://provider.example.com:8443" });
      const handleRequest = vi.fn((_, res) => res.end("Hello, World!"));
      const { providerUrl } = await startProviderServer({ certPair: validCertPair, handlers: { "/200.txt": handleRequest } });
      await startServer({ REST_API_NODE_URL: chainServer.url, PROVIDER_INVENTORY_API_URL: inventoryServer.url });

      const response = await request("/", {
        method: "POST",
        body: JSON.stringify({ method: "GET", url: `${providerUrl}/200.txt`, providerAddress })
      });

      expect(response.status).toBe(400);
      expect(handleRequest).not.toHaveBeenCalled();
    });

    it("proxies to the host the provider inventory has on record while chain cannot be queried", async () => {
      const providerAddress = generateBech32();
      const validCertPair = await createX509CertPair({ commonName: providerAddress });
      const chainServer = await startChainApiServer([validCertPair.cert], { interceptRequest: failProviderLookup });
      const { providerUrl } = await startProviderServer({ certPair: validCertPair });
      const inventoryServer = await startProviderInventoryApiServer({ [providerAddress]: providerUrl });
      await startServer({ REST_API_NODE_URL: chainServer.url, PROVIDER_INVENTORY_API_URL: inventoryServer.url });

      const response = await request("/", {
        method: "POST",
        body: JSON.stringify({ method: "GET", url: `${providerUrl}/200.txt`, providerAddress })
      });

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("Hello, World!");
    });

    function failProviderLookup(req: IncomingMessage, res: ServerResponse): boolean {
      if (!req.url?.includes("/akash/provider/")) return false;
      res.writeHead(503, { Connection: "close" });
      res.end();
      return true;
    }
  });

  describe("bounds the host lookup when chain never answers", () => {
    it("proxies to a provider it has not looked up yet once the lookup times out", async () => {
      const providerAddress = generateBech32();
      const validCertPair = await createX509CertPair({ commonName: providerAddress });
      const chainServer = await startChainApiServer([validCertPair.cert], {
        interceptRequest(req) {
          return !!req.url?.includes("/akash/provider/");
        }
      });
      const { providerUrl } = await startProviderServer({ certPair: validCertPair });
      await startServer({ REST_API_NODE_URL: chainServer.url });

      const response = await request("/", {
        method: "POST",
        body: JSON.stringify({ method: "GET", url: `${providerUrl}/200.txt`, providerAddress })
      });

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("Hello, World!");
    });
  });

  describe("rejects forbidden target URLs before connecting", () => {
    const FORBIDDEN_URLS = [
      ["a hostname ending in .local", "https://provider.local/200.txt"],
      ["a hostname ending in .svc.cluster.local", "https://tx-signer.console.svc.cluster.local/healthz"],
      ["an http:// scheme", "http://provider.example.com/200.txt"],
      ["an IPv4 literal", "https://10.0.0.1:8443/200.txt"],
      ["an IPv6 literal", "https://[fe80::1]:8443/200.txt"]
    ] as const;

    it.each(FORBIDDEN_URLS)("returns 400 when target URL has %s", async (_label, url) => {
      const providerAddress = generateBech32();
      const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });
      const chainServer = await startChainApiServer([validCertPair.cert]);
      await startServer({ REST_API_NODE_URL: chainServer.url });

      const response = await request("/", {
        method: "POST",
        body: JSON.stringify({
          method: "GET",
          url,
          providerAddress
        })
      });

      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body).toEqual(
        expect.objectContaining({
          error: expect.objectContaining({
            issues: expect.arrayContaining([expect.objectContaining({ path: expect.arrayContaining(["url"]) })])
          })
        })
      );
    });

    it("returns 400 when the hostname resolves to a private network address", async () => {
      const providerAddress = generateBech32();
      const validCertPair = await createX509CertPair({ commonName: providerAddress, validFrom: new Date(Date.now() - ONE_HOUR) });
      const chainServer = await startChainApiServer([validCertPair.cert]);
      const { providerUrl } = await startProviderServer({ certPair: validCertPair });
      await startServer({ REST_API_NODE_URL: chainServer.url, ALLOW_PROXY_TO_LOCAL_NETWORK: "false" });

      const response = await request("/", {
        method: "POST",
        body: JSON.stringify({
          method: "GET",
          url: `${providerUrl}/200.txt`,
          providerAddress
        })
      });

      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body).toEqual(
        expect.objectContaining({
          error: expect.objectContaining({
            issues: expect.arrayContaining([
              expect.objectContaining({
                path: ["url"],
                params: { reason: "invalid" }
              })
            ])
          })
        })
      );
    });
  });
});
