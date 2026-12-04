import type { Attributes } from "@akashnetwork/instrumentation";
import { trace } from "@akashnetwork/instrumentation";
import type { LoggerService } from "@akashnetwork/logging";
import dns from "dns";
import type http from "http";
import type { Socket } from "net";
import WebSocket from "ws";
import { z } from "zod";

import type { NetworkLookup } from "../utils/createForbidPrivateNetworkLookup/createForbidPrivateNetworkLookup";
import { addProviderAuthValidation, providerRequestSchema } from "../utils/schema";
import { sendWithBackpressure } from "../utils/sendWithBackpressure/sendWithBackpressure";
import { propagateTracingContext, traceActiveSpan } from "../utils/telemetry";
import type { CertificateValidator } from "./CertificateValidator/CertificateValidator";
import { ProviderCertificateAgent, ProviderCertificateRejectedError } from "./ProviderCertificateAgent/ProviderCertificateAgent";
import type { ProviderHostVerifier } from "./ProviderHostVerifier/ProviderHostVerifier";
import type { ClientWebSocketStats, WebsocketStats, WebSocketUsage } from "./WebsocketStats";

const MESSAGE_SCHEMA = addProviderAuthValidation(
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("ping")
    }),
    providerRequestSchema.extend({
      type: z.literal("websocket"),
      data: z
        .string()
        .optional()
        .describe(
          "Currently it's used only for service shell communication and stores only buffered representation of string in char codes something like this: Array.from(Uint8Array).join(', ')"
        )
    })
  ])
);
type WsMessage = z.infer<typeof MESSAGE_SCHEMA> & { id: unknown };

// @see https://www.rfc-editor.org/rfc/rfc6455.html#page-46
/** Client messages carry shell input, so this is far above what a session sends while bounding what one message costs to parse. */
export const MAX_CLIENT_MESSAGE_BYTES = 1024 * 1024;

/** Providers stream logs and shell output in small frames, so this is far above a real frame while bounding what one frame holds. */
export const MAX_PROVIDER_MESSAGE_BYTES = 4 * 1024 * 1024;

/** Without compression ws reads each provider frame synchronously, so it never resumes a provider socket that sendWithBackpressure paused. */
const PROVIDER_SOCKET_OPTIONS = { maxPayload: MAX_PROVIDER_MESSAGE_BYTES, perMessageDeflate: false };

const WS_ERRORS = {
  VIOLATED_POLICY: 1008
};

export class WebsocketServer {
  private readonly openProviderSockets: Record<string, WebSocketDetails> = {};
  private wss?: WebSocket.Server;

  constructor(
    private readonly appServer: http.Server,
    private readonly certificateValidator: CertificateValidator,
    private readonly providerHostVerifier: ProviderHostVerifier,
    private readonly wsStats: WebsocketStats,
    private readonly logger?: LoggerService,
    private readonly networkLookup?: NetworkLookup
  ) {}

  get listening(): boolean {
    return !!this.wss;
  }

  close(cb?: (error?: Error) => void): void {
    if (!this.wss) return cb?.();
    this.wss.close(cb);
  }

  listen(): this {
    const wss = new WebSocket.Server({ noServer: true, maxPayload: MAX_CLIENT_MESSAGE_BYTES });
    this.wss = wss;

    this.appServer.on("upgrade", (request, socket, head) =>
      traceActiveSpan("ws.connection", span => {
        this.logger?.info(`Upgrading connection to websocket: ${request.url}`);
        wss.handleUpgrade(
          request,
          socket,
          head,
          propagateTracingContext(socket => {
            wss.emit("connection", socket, request);
            span.end();
          })
        );
      })
    );

    this.wss.on("connection", ws => {
      const stats = this.wsStats.create();
      const trackingSpan = trace.getActiveSpan();
      trackingSpan?.setAttribute("ws.id", stats.id);
      trackingSpan?.setAttribute("ws.url", ws.url);

      ws.on(
        "message",
        propagateTracingContext((messageStr: string) =>
          traceActiveSpan("ws.message", span => {
            let newOrLegacyMessage: Record<string, unknown> | undefined;
            try {
              newOrLegacyMessage = typeof messageStr === "string" ? JSON.parse(messageStr) : undefined;
            } catch {
              this.logger?.error({
                event: "CLIENT_MESSAGE_INVALID_JSON",
                message: "Received message is not a JSON string",
                messageLength: messageStr?.length,
                messageType: typeof messageStr,
                messageConstructor: messageStr?.constructor?.name
              });
            }

            if (!newOrLegacyMessage) {
              return ws.send(
                JSON.stringify({
                  type: "websocket",
                  message: "Message is not a JSON string",
                  error: "Invalid message format"
                })
              );
            }

            const parsedMessage = MESSAGE_SCHEMA.safeParse(newOrLegacyMessage);
            if (parsedMessage.error) {
              this.logger?.error({
                event: "CLIENT_MESSAGE_INVALID_JSON",
                message: "Message doesn't match expected schema",
                error: parsedMessage.error
              });
              if (isJwtExpiredError(parsedMessage.error)) {
                return ws.send(
                  JSON.stringify({
                    type: "websocket",
                    error: "tokenExpired"
                  })
                );
              }
              return ws.send(
                JSON.stringify({
                  type: "websocket",
                  message: "Message doesn't match expected schema",
                  error: "Invalid message format",
                  errors: parsedMessage.error.errors
                })
              );
            }

            const message = parsedMessage.data as WsMessage;
            const attributes: Attributes = {
              type: message.type
            };
            if (message.type === "websocket") {
              attributes.providerUrl = message.url;
              attributes.providerAddress = message.providerAddress;
              attributes.function = getWebSocketUsage(message);
              attributes.authenticationType = message.auth?.type;
            }

            span.setAttributes(attributes);
            this.logger?.info({
              event: "NEW_WEBSOCKET_MESSAGE",
              attributes
            });

            this.handleMessage(message, ws, stats);
            span.end();
          })
        )
      );

      ws.on(
        "close",
        propagateTracingContext(() => {
          this.logger?.info("Closing socket");
          stats.close();

          if (stats.id in this.openProviderSockets) {
            this.openProviderSockets[stats.id].ws.terminate();
            delete this.openProviderSockets[stats.id];
          } else {
            this.logger?.debug("Corresponding provider socket not found");
          }

          trackingSpan?.end();
        })
      );

      ws.on(
        "error",
        propagateTracingContext(error => {
          this.logger?.error({
            event: "CLIENT_WEBSOCKET_ERROR",
            error
          });
        })
      );
    });

    return this;
  }

  private handleMessage(message: WsMessage, ws: WebSocket, stats: ClientWebSocketStats): void {
    stats.setUsage(getWebSocketUsage(message));

    try {
      if (message.type === "ping") {
        ws.send(
          JSON.stringify({
            type: "pong"
          })
        );
      } else if (message.type === "websocket") {
        this.proxyMessageToProvider(message, ws, stats);
      }
    } catch (err) {
      this.logger?.error({
        event: "CLIENT_MESSAGE_SEND_ERROR",
        error: err
      });
      ws.send(
        JSON.stringify({
          id: message.id,
          error: "Unable to send message to provider socket",
          type: message.type
        })
      );
    }
  }

  private proxyMessageToProvider(message: Extract<WsMessage, { type: "websocket" }>, ws: WebSocket, stats: ClientWebSocketStats): void {
    const url = message.url.replace("https://", "wss://");

    let socketDetails = this.openProviderSockets[stats.id];
    if (
      !socketDetails ||
      socketDetails.ws.url !== url ||
      socketDetails.ws.readyState === WebSocket.CLOSED ||
      socketDetails.ws.readyState === WebSocket.CLOSING
    ) {
      socketDetails?.ws.terminate();
      socketDetails = this.createProviderSocket(url, {
        wsId: stats.id,
        auth: message.auth,
        providerAddress: message.providerAddress,
        providerUrl: message.url
      });
      this.linkSockets(socketDetails, ws, stats);
    }

    if (!message.data) {
      this.logger?.info(`Do not proxy "${message.type}" message because it has no data`);
      return;
    }

    const data = message.isBase64 ? Buffer.from(message.data, "base64") : Buffer.from(message.data.split(",") as any);
    const callback = propagateTracingContext((error?: Error) => {
      if (error) {
        this.logger?.error({
          event: "CLIENT_MESSAGE_SEND_ERROR",
          error
        });
      }
    });
    const proxyMessage = propagateTracingContext(() => {
      this.logger?.debug(`Provider is verified, proxying "${message.type}" message`);
      socketDetails.ws.send(data, callback);
    });

    if (socketDetails.ws.readyState === WebSocket.OPEN && socketDetails.verification === "finished") {
      proxyMessage();
    } else {
      this.logger?.info(`Provider is not verified, waiting for certificate validation`);
      socketDetails.ws.once("verified", proxyMessage);
    }
  }

  private createProviderSocket(url: string, options: CreateProviderSocketOptions) {
    this.logger?.info(`Initializing new provider websocket connection: ${url}`);

    const pws = this.connectWebSocket(url, options);
    if (isShellWithoutStdin(url)) stopAnsweringPings(pws);

    this.openProviderSockets[options.wsId] = { ws: pws, verification: "in-progress" };
    const wsDetails = this.openProviderSockets[options.wsId];

    pws.on(
      "upgrade",
      propagateTracingContext(response => {
        wsDetails.socket = response.socket;
        wsDetails.verification = "finished";
        emitVerifiedWhenOpen(pws);
      })
    );
    pws.on(
      "error",
      propagateTracingContext(error => {
        if (!(error instanceof ProviderCertificateRejectedError)) return;

        wsDetails.verification = "failed";
        wsDetails.certificateRejection = error.code === "noCertificate" ? error.code : `invalidCertificate.${error.code}`;
        this.logger?.warn({
          event: "PROVIDER_INVALID_CERTIFICATE",
          connectionType: "websocket",
          code: error.code,
          providerAddress: options.providerAddress,
          error: error.cause
        });
      })
    );

    return wsDetails;
  }

  private connectWebSocket(url: string, options: CreateProviderSocketOptions) {
    const lookup = this.createRegisteredHostLookup(options.providerUrl, options.providerAddress);

    const { certificateValidator } = this;
    const { providerAddress } = options;

    if (options.auth?.type === "mtls") {
      return new WebSocket(url, {
        key: options.auth.keyPem,
        cert: options.auth.certPem,
        ...PROVIDER_SOCKET_OPTIONS,
        agent: new ProviderCertificateAgent({
          // do not use TLS session resumption for websocket
          sessionTimeout: 0,
          rejectUnauthorized: false,
          servername: "", // disable SNI for mtls authentication
          lookup,
          certificateValidator,
          providerAddress
        })
      });
    }

    const headers = options.auth ? { Authorization: `Bearer ${options.auth.token}` } : {};

    return new WebSocket(url, {
      headers,
      ...PROVIDER_SOCKET_OPTIONS,
      agent: new ProviderCertificateAgent({
        // do not use TLS session resumption for websocket
        sessionTimeout: 0,
        rejectUnauthorized: false,
        lookup,
        certificateValidator,
        providerAddress
      })
    });
  }

  /** Checking the host as the dial's DNS lookup keeps anything from being sent to a host the provider did not register. */
  private createRegisteredHostLookup(providerUrl: string, providerAddress: string): NetworkLookup {
    return (hostname, lookupOptions, callback) => {
      this.providerHostVerifier.canProxyTo(providerUrl, providerAddress).then(
        canProxy => {
          if (canProxy) return (this.networkLookup ?? dns.lookup)(hostname, lookupOptions, callback);

          const unregistered: NodeJS.ErrnoException = new Error(`${new URL(providerUrl).origin} is not the host registered by ${providerAddress}`);
          unregistered.code = "EFORBIDDEN";
          callback(unregistered, "");
        },
        error => callback(error, "")
      );
    };
  }

  private linkSockets(providerSocketDetails: WebSocketDetails, ws: WebSocket, stats: ClientWebSocketStats): void {
    const providerWs = providerSocketDetails.ws;

    providerWs.on(
      "open",
      propagateTracingContext(() => {
        this.logger?.info(`Connected to provider websocket: ${providerWs.url}`);
      })
    );

    providerWs.on(
      "message",
      propagateTracingContext(socketMessage => {
        if (
          !socketMessage ||
          (Object.hasOwn(socketMessage, "byteLength") && (socketMessage as Buffer).byteLength === 0) ||
          (Object.hasOwn(socketMessage, "length") && (socketMessage as string | unknown[]).length === 0)
        ) {
          this.logger?.info(`Received empty message from provider. Skipping...`);
          return;
        }

        const data = JSON.stringify({
          type: "websocket",
          message: socketMessage
        });
        stats.logDataTransfer(Buffer.from(data).length);
        sendWithBackpressure(ws, data, providerSocketDetails.socket);
      })
    );

    providerWs.on(
      "error",
      propagateTracingContext(error => {
        if (error instanceof ProviderCertificateRejectedError) return;

        this.logger?.error({
          event: "PROVIDER_WEBSOCKET_ERROR",
          error
        });
        const data = JSON.stringify({
          type: "websocket",
          message: "Received error from provider websocket",
          error: "Received error from provider websocket"
        });
        stats.logDataTransfer(Buffer.from(data).length);
        ws.send(data);
      })
    );

    providerWs.on(
      "close",
      propagateTracingContext((code, reason) => {
        delete this.openProviderSockets[stats.id];
        this.logger?.info({
          event: "PROVIDER_WEBSOCKET_CLOSED",
          code,
          reason
        });

        if (providerSocketDetails.verification !== "in-progress") {
          const { certificateRejection } = providerSocketDetails;
          const data = JSON.stringify({
            type: "websocket",
            message: "",
            closed: true,
            code: certificateRejection ? WS_ERRORS.VIOLATED_POLICY : code,
            reason: certificateRejection ?? reason
          });
          stats.logDataTransfer(Buffer.from(data).length);
          ws.send(data);
        }
      })
    );
  }
}

interface CreateProviderSocketOptions {
  wsId: string;
  auth?: z.infer<typeof providerRequestSchema>["auth"];
  providerAddress: string;
  providerUrl: string;
}

export function emitVerifiedWhenOpen(ws: WebSocket): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.emit("verified");
    return;
  }
  ws.once("open", () => ws.emit("verified"));
}

export function isShellWithoutStdin(url: string): boolean {
  const { pathname, searchParams } = new URL(url);
  return pathname.endsWith("/shell") && searchParams.get("stdin") !== "1";
}

/** A provider shell without stdin never reads its socket, so a pong left unread there turns its close into a reset that drops the output still queued. */
export function stopAnsweringPings(ws: Pick<WebSocket, "pong">): void {
  ws.pong = (_data, _mask, reportPongSent) => (reportPongSent as (() => void) | undefined)?.();
}

export function isJwtExpiredError(error: z.ZodError): boolean {
  return error.errors.some(issue => {
    if (issue.code !== z.ZodIssueCode.custom) return false;
    if (issue.path[0] !== "auth" || issue.path[1] !== "token") return false;
    const params = (issue as { params?: { errors?: unknown } }).params;
    return Array.isArray(params?.errors) && params.errors.includes("Token has expired");
  });
}

function getWebSocketUsage(message: any): WebSocketUsage {
  if (message.type === "websocket") {
    if (message.url.includes("logs?follow=false&tail=10000000")) return "DownloadLogs";
    if (message.url.includes("logs?follow=true")) return "StreamLogs";
    if (message.url.includes("kubeevents?follow=true")) return "StreamEvents";
    if (message.url.includes("/shell?stdin=")) return "Shell";
  }

  return "Unknown";
}

interface WebSocketDetails {
  ws: WebSocket;
  verification: "in-progress" | "finished" | "failed";
  certificateRejection?: string;
  socket?: Socket;
}
