import { JwtTokenManager } from "@akashnetwork/chain-sdk";
import { Secp256k1HdWallet } from "@cosmjs/amino";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { setTimeout } from "timers/promises";
import type { TLSSocket } from "tls";
import WebSocket from "ws";

import { MAX_CLIENT_MESSAGE_BYTES, MAX_PROVIDER_MESSAGE_BYTES } from "../../src/services/WebsocketServer";
import { createX509CertPair } from "../seeders/createX509CertPair";
import { generateBech32, registerProviderHost, startChainApiServer, stopChainAPIServer } from "../setup/chainApiServer";
import { startProviderServer, stopProviderServer } from "../setup/providerServer";
import { startServer, stopServer } from "../setup/proxyServer";

describe("Provider proxy ws", () => {
  afterEach(() => {
    stopProviderServer();
    stopServer();
    stopChainAPIServer();
  });

  it("proxies provider websocket messages", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair,
      websocketServer: {
        enable: true,
        onConnection(pws) {
          pws.send("connected");
          const messages: string[] = [];
          pws.on("message", (data: Buffer) => {
            messages.push(data.toString());
            if (data.toString() === "flush") {
              pws.send(JSON.stringify(messages));
            }
          });
        }
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);

    await new Promise(resolve => ws.once("open", resolve));

    ws.send(JSON.stringify(ourMessage("hello", providerUrl, { providerAddress })));
    ws.send(JSON.stringify(ourMessage("test", providerUrl, { providerAddress })));

    expect(await waitForMessage(ws)).toEqual(providerMessage("connected"));

    ws.send(JSON.stringify(ourMessage("flush", providerUrl, { providerAddress })));
    expect(await waitForMessage(ws)).toEqual(providerMessage(JSON.stringify(["hello", "test", "flush"])));
  });

  it("responds to ping messages", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    await startProviderServer({
      certPair,
      websocketServer: {
        enable: true,
        onConnection: pws => {
          pws.on("message", (data: Buffer) => {
            if (data.toString() === "ping") {
              pws.send("pong");
            }
          });
        }
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);

    await new Promise(resolve => ws.once("open", resolve));
    ws.send(JSON.stringify({ type: "ping" }));

    expect(await waitForMessage(ws)).toEqual({ type: "pong" });
  });

  it("does not connect to provider socket until 1st message is sent", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair,
      websocketServer: {
        enable: true,
        onConnection: pws => pws.send("connected")
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);

    const [providerMessageOnConnect] = await Promise.all([
      Promise.race([waitForMessage(ws), setTimeout(200, null)]),
      new Promise(resolve => ws.once("open", resolve))
    ]);
    expect(providerMessageOnConnect).toBe(null);

    ws.send(JSON.stringify(ourMessage("hello", providerUrl, { providerAddress })));

    expect(await waitForMessage(ws)).toEqual(providerMessage("connected"));
  });

  it('does not send message to provider socket if "data" property is empty', async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair,
      websocketServer: {
        enable: true,
        onConnection: pws =>
          pws.on("message", () => {
            pws.send("received");
          })
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);

    await new Promise(resolve => ws.once("open", resolve));
    ws.send(JSON.stringify(ourMessage("", providerUrl, { providerAddress })));

    const receivedProviderMessage = await Promise.race([waitForMessage(ws), setTimeout(200, null)]);

    expect(receivedProviderMessage).toBe(null);
  });

  it("closes provider websocket when client websocket is closed", async () => {
    const onProviderWsClose = vi.fn();
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair,
      websocketServer: {
        enable: true,
        onConnection: pws => pws.on("close", onProviderWsClose)
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);

    await new Promise(resolve => ws.once("open", resolve));
    ws.send(JSON.stringify(ourMessage("hello", providerUrl, { providerAddress })));
    await setTimeout(100);
    ws.close();
    await setTimeout(100);

    expect(onProviderWsClose).toHaveBeenCalled();
  });

  it("sends close message if provider socket has been closed", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair,
      websocketServer: {
        enable: true,
        onConnection: pws =>
          pws.on("message", data => {
            if (data.toString() === "please_close") {
              pws.close(1000);
            }
          })
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);

    await new Promise(resolve => ws.once("open", resolve));
    ws.send(JSON.stringify(ourMessage("please_close", providerUrl, { providerAddress })));
    expect(await waitForMessage(ws)).toEqual(
      providerMessage("", {
        closed: true,
        code: 1000,
        reason: ""
      })
    );
  });

  it('validates server certificate if "providerAddress" are provided', async () => {
    const providerAddress = generateBech32();
    const validCertPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([validCertPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair: validCertPair,
      websocketServer: {
        enable: true,
        onConnection: pws => {
          pws.send("connected");
          pws.on("message", data => pws.send(`replied: ${data.toString()}`));
        }
      }
    });
    const providerAddressWithoutCertificate = generateBech32();
    registerProviderHost(providerAddressWithoutCertificate, providerUrl);
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);
    await new Promise(resolve => ws.once("open", resolve));

    ws.send(
      JSON.stringify(
        ourMessage("test1", providerUrl, {
          providerAddress: providerAddressWithoutCertificate
        })
      )
    );

    expect(await waitForMessage(ws)).toEqual(
      providerMessage("", {
        closed: true,
        code: 1008,
        reason: "invalidCertificate.unknownCertificate"
      })
    );

    ws.send(
      JSON.stringify(
        ourMessage("test2", providerUrl, {
          providerAddress
        })
      )
    );
    expect(await waitForMessage(ws)).toEqual(providerMessage("connected"));
    expect(await waitForMessage(ws)).toEqual(providerMessage("replied: test2"));
  });

  it("sends no upgrade request to a provider whose certificate is not on chain", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([]);
    const onConnection = vi.fn();
    const { providerUrl } = await startProviderServer({ certPair, websocketServer: { enable: true, onConnection } });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);
    await new Promise(resolve => ws.once("open", resolve));

    ws.send(JSON.stringify(ourMessage("hello", providerUrl, { providerAddress })));

    expect(await waitForMessage(ws)).toEqual(providerMessage("", { closed: true, code: 1008, reason: "invalidCertificate.unknownCertificate" }));
    expect(onConnection).not.toHaveBeenCalled();
  });

  it("does not connect to a provider socket on a host other than the one the provider registered", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const onConnection = vi.fn();
    const { providerUrl } = await startProviderServer({ certPair, websocketServer: { enable: true, onConnection } });
    registerProviderHost(providerAddress, "https://provider.example.com:8443");
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);
    await new Promise(resolve => ws.once("open", resolve));

    ws.send(JSON.stringify(ourMessage("hello", providerUrl, { providerAddress })));

    expect(await waitForMessage(ws)).toEqual(providerMessage("Received error from provider websocket", { error: "Received error from provider websocket" }));
    expect(onConnection).not.toHaveBeenCalled();
  });

  it("does not connect to a provider socket whose registered host resolves to a private network address", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const onConnection = vi.fn();
    const { providerUrl } = await startProviderServer({ certPair, websocketServer: { enable: true, onConnection } });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url, ALLOW_PROXY_TO_LOCAL_NETWORK: "false" });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);
    await new Promise(resolve => ws.once("open", resolve));

    ws.send(JSON.stringify(ourMessage("hello", providerUrl, { providerAddress })));

    expect(await waitForMessage(ws)).toEqual(providerMessage("Received error from provider websocket", { error: "Received error from provider websocket" }));
    expect(onConnection).not.toHaveBeenCalled();
  });

  it("supports mtls authentication", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair,
      requireClientCertificate: true,
      websocketServer: {
        enable: true,
        onConnection(pws, req) {
          const clientCert = (req.socket as TLSSocket).getPeerCertificate();
          pws.send(`authenticated:${!!clientCert}`);
        }
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);

    await new Promise(resolve => ws.once("open", resolve));

    const clientCertPair = await createX509CertPair({ commonName: generateBech32() });
    ws.send(
      JSON.stringify(
        ourMessage("hello", providerUrl, {
          providerAddress,
          auth: {
            type: "mtls",
            certPem: clientCertPair.cert.toString(),
            keyPem: clientCertPair.key
          }
        })
      )
    );

    expect(await waitForMessage(ws)).toEqual(providerMessage("authenticated:true"));

    ws.send(
      JSON.stringify(
        ourMessage("hello", providerUrl, {
          providerAddress,
          auth: {
            type: "mtls",
            certPem: "asdasdasd",
            keyPem: "asdasd"
          }
        })
      )
    );

    const response = (await waitForMessage(ws)) as { errors: any[] };
    expect(response.errors).toEqual(
      expect.arrayContaining([
        {
          code: "custom",
          message: "is not a valid certificate",
          path: ["auth", "certPem"],
          params: {
            reason: "invalid"
          }
        }
      ])
    );
  });

  it("supports jwt authentication", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair,
      requireClientCertificate: true,
      websocketServer: {
        enable: true,
        onConnection(pws, req) {
          pws.send(`authenticated:${!!req.headers.authorization}`);
        }
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);

    await new Promise(resolve => ws.once("open", resolve));

    const wallet = await Secp256k1HdWallet.generate(24, { prefix: "akash" });
    const tokenManager = new JwtTokenManager(wallet);
    const token = await tokenManager.generateToken({
      iss: (await wallet.getAccounts())[0].address,
      exp: Math.floor(Date.now() / 1000) + 3600,
      iat: Math.floor(Date.now() / 1000),
      version: "v1",
      leases: { access: "full" }
    });
    ws.send(
      JSON.stringify(
        ourMessage("hello", providerUrl, {
          providerAddress,
          auth: {
            type: "jwt",
            token
          }
        })
      )
    );

    expect(await waitForMessage(ws)).toEqual(providerMessage("authenticated:true"));

    ws.send(
      JSON.stringify(
        ourMessage("hello", providerUrl, {
          providerAddress,
          auth: {
            type: "jwt",
            token: "testst"
          }
        })
      )
    );

    const response = (await waitForMessage(ws)) as { errors: any[] };
    expect(response.errors).toEqual(
      expect.arrayContaining([
        {
          code: "custom",
          message: "is not a valid JWT token",
          path: ["auth", "token"],
          params: {
            errors: ["Invalid token"]
          }
        }
      ])
    );
  });

  it("emits a structured tokenExpired payload when the client sends an expired JWT", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair,
      websocketServer: { enable: true, onConnection: pws => pws.send("connected") }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);

    await new Promise(resolve => ws.once("open", resolve));

    const wallet = await Secp256k1HdWallet.generate(24, { prefix: "akash" });
    const tokenManager = new JwtTokenManager(wallet);
    const issuer = (await wallet.getAccounts())[0].address;
    const validToken = await tokenManager.generateToken({
      iss: issuer,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      version: "v1",
      leases: { access: "full" }
    });
    const expiredToken = withExpiredPayload(validToken, issuer);

    ws.send(
      JSON.stringify(
        ourMessage("hello", providerUrl, {
          providerAddress,
          auth: { type: "jwt", token: expiredToken }
        })
      )
    );

    expect(await waitForMessage(ws)).toEqual({
      type: "websocket",
      error: "tokenExpired"
    });
  });

  it("closes the client connection with code 1009 when a client message exceeds the size limit", async () => {
    const chainServer = await startChainApiServer([]);
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);
    await new Promise(resolve => ws.once("open", resolve));
    const closed = new Promise<number>(resolve => ws.once("close", resolve));

    ws.send("a".repeat(MAX_CLIENT_MESSAGE_BYTES + 1));

    expect(await closed).toBe(1009);
  });

  it("closes the provider connection without relaying a provider message that exceeds the size limit", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair,
      websocketServer: {
        enable: true,
        onConnection: pws => pws.on("message", () => pws.send(Buffer.alloc(MAX_PROVIDER_MESSAGE_BYTES + 1)))
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);
    await new Promise(resolve => ws.once("open", resolve));
    const received: Array<{ message: unknown; closed?: boolean }> = [];
    const providerClosed = new Promise<void>(resolve =>
      ws.on("message", data => {
        const message = JSON.parse(data.toString());
        received.push(message);
        if (message.closed) resolve();
      })
    );

    ws.send(JSON.stringify(ourMessage("hello", providerUrl, { providerAddress })));
    await providerClosed;

    expect(received).toEqual([
      providerMessage("Received error from provider websocket", { error: "Received error from provider websocket" }),
      expect.objectContaining({ type: "websocket", closed: true })
    ]);
  });

  it("connects to a provider that offers compression without negotiating it", async () => {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    let negotiatedExtensions: string | undefined;
    const { providerUrl } = await startProviderServer({
      certPair,
      websocketServer: {
        enable: true,
        perMessageDeflate: true,
        onConnection: pws => {
          negotiatedExtensions = pws.extensions;
          pws.send("connected");
        }
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);
    await new Promise(resolve => ws.once("open", resolve));

    ws.send(JSON.stringify(ourMessage("hello", providerUrl, { providerAddress })));

    expect(await waitForMessage(ws)).toEqual(providerMessage("connected"));
    expect(negotiatedExtensions).toBe("");
  });

  it("does not answer provider pings on a shell without stdin", async () => {
    expect(await countPongsAnsweredOn("/lease/1/1/1/shell?stdin=0&tty=0&podIndex=0&cmd0=cat")).toBe(0);
  });

  it.each([
    { session: "a shell with stdin", path: "/lease/1/1/1/shell?stdin=1&tty=1&podIndex=0&cmd0=sh" },
    { session: "a log stream", path: "/lease/1/1/1/logs?follow=true&tail=100" }
  ])("answers provider pings on $session", async ({ path }) => {
    expect(await countPongsAnsweredOn(path)).toBe(1);
  });

  async function countPongsAnsweredOn(path: string): Promise<number> {
    const providerAddress = generateBech32();
    const certPair = await createX509CertPair({ commonName: providerAddress });
    const chainServer = await startChainApiServer([certPair.cert]);
    const { providerUrl } = await startProviderServer({
      certPair,
      websocketServer: {
        enable: true,
        onConnection: pws => {
          let pongs = 0;
          pws.on("pong", () => pongs++);
          pws.on("message", () => pws.send(JSON.stringify({ pongs })));
          pws.ping();
          pws.send("pinged");
        }
      }
    });
    const proxyServerUrl = await startServer({ REST_API_NODE_URL: chainServer.url });
    const ws = new WebSocket(`${proxyServerUrl}/ws`);
    await new Promise(resolve => ws.once("open", resolve));

    ws.send(JSON.stringify(ourMessage("", providerUrl, { providerAddress }, path)));
    expect(await waitForMessage(ws)).toEqual(providerMessage("pinged"));
    ws.send(JSON.stringify(ourMessage("count", providerUrl, { providerAddress }, path)));
    const { message } = await waitForMessage<{ message: string }>(ws);

    return JSON.parse(message).pongs;
  }

  function withExpiredPayload(token: string, issuer: string): string {
    const [header, , signature] = token.split(".");
    const now = Math.floor(Date.now() / 1000);
    const expiredPayload = {
      iss: issuer,
      iat: now - 7200,
      nbf: now - 7200,
      exp: now - 60,
      version: "v1",
      leases: { access: "full" }
    };
    const encoded = Buffer.from(JSON.stringify(expiredPayload)).toString("base64url");
    return `${header}.${encoded}.${signature}`;
  }

  function providerMessage<T>(message: T, extra?: Record<string, any>) {
    return {
      ...extra,
      type: "websocket",
      message
    };
  }

  function ourMessage(message: string, url: string, extra?: Record<string, any>, path = "/test") {
    return {
      ...extra,
      type: "websocket",
      data: message
        .split("")
        .map(char => char.charCodeAt(0))
        .join(","),
      url: `${url}${path}`,
      providerAddress: extra?.providerAddress || generateBech32()
    };
  }

  function waitForMessage<T>(ws: WebSocket) {
    return new Promise<T>(resolve => {
      ws.once("message", data => resolve(JSON.parse(data.toString())));
    });
  }
});
