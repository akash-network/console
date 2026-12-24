import { createServer } from "node:http";

import { API_RESPONSES } from "../browser/api-stub/api-responses";
import { toConsoleApiValidator } from "../browser/api-stub/validators";
import { close, listen } from "./http-server";

const EXPLORER_PREFIX = "/explorer/v1/";
const VALIDATOR_PREFIX = "/v1/validators/";
const CORS_HEADERS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };

/** Passes the explorer's reads on to the indexer as console-api does, and answers the feature flags and the rest of the app from the stub. */
export async function startGateway(port: number, indexerUrl: string) {
  const server = createServer(async (request, response) => {
    if (request.method === "OPTIONS") {
      response.writeHead(204, CORS_HEADERS).end();
      return;
    }

    const { status, body } = await answer(new URL(request.url ?? "/", "http://localhost"), indexerUrl);
    response.writeHead(status, { ...CORS_HEADERS, "content-type": "application/json" }).end(body);
  });
  await listen(server, port);

  return () => close(server);
}

async function answer({ pathname, searchParams }: URL, indexerUrl: string): Promise<{ status: number; body: string }> {
  if (pathname.startsWith(EXPLORER_PREFIX)) {
    const response = await fetch(`${indexerUrl}/v1/${encodeSegments(pathname.slice(EXPLORER_PREFIX.length))}?${searchParams}`);
    return { status: response.status, body: await response.text() };
  }

  if (pathname.startsWith(VALIDATOR_PREFIX)) {
    const response = await fetch(`${indexerUrl}/v1/validators/${encodeSegments(pathname.slice(VALIDATOR_PREFIX.length))}`);
    const body = await response.json();
    return { status: response.status, body: JSON.stringify(response.ok ? toConsoleApiValidator(body.data) : body) };
  }

  const stub = API_RESPONSES[pathname];
  const body = typeof stub === "function" ? stub(searchParams) : stub;
  return { status: body === undefined ? 404 : 200, body: JSON.stringify(body ?? { message: "Not found" }) };
}

function encodeSegments(path: string): string {
  return path
    .split("/")
    .map(segment => encodeURIComponent(decodeURIComponent(segment)))
    .join("/");
}
