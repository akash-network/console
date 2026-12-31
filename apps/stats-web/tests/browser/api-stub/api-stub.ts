import { createServer } from "node:http";

import { API_RESPONSES } from "./api-responses";

const API_STUB_PORT = 3102;

export const API_STUB_URL = `http://localhost:${API_STUB_PORT}`;

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS"
};

/** Stands in for console-api and Unleash, for the pages the app renders on the server as well as the requests the browser sends. */
export async function startApiStub() {
  const server = createServer((request, response) => {
    if (request.method === "OPTIONS") {
      response.writeHead(204, CORS_HEADERS).end();
      return;
    }

    const { pathname, searchParams } = new URL(request.url ?? "/", API_STUB_URL);
    const answer = API_RESPONSES[pathname];
    const body = typeof answer === "function" ? answer(searchParams) : answer;

    response.writeHead(body === undefined ? 404 : 200, { ...CORS_HEADERS, "content-type": "application/json" });
    response.end(JSON.stringify(body ?? { message: "Not found" }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(API_STUB_PORT, resolve);
  });

  return () => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  };
}
