#!/usr/bin/env node
/**
 * HTTP CONNECT proxy so Podman Playwright egresses via the Mac host.
 * Listens on 0.0.0.0:8888 → host.containers.internal:8888 from Podman.
 */
import { createServer } from "node:http";
import { connect } from "node:net";

const PORT = Number(process.env.HOST_PROXY_PORT || 8888);
const HOST = process.env.HOST_PROXY_BIND || "0.0.0.0";

const server = createServer((req, res) => {
  res.writeHead(405, { "Content-Type": "text/plain" });
  res.end("CONNECT-only proxy for court-booker\n");
});

server.on("connect", (req, clientSocket, head) => {
  const target = req.url || "";
  const [hostname, portRaw] = target.split(":");
  const port = Number(portRaw || 443);

  if (!hostname || !Number.isFinite(port)) {
    clientSocket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    clientSocket.destroy();
    return;
  }

  const serverSocket = connect({ host: hostname, port }, () => {
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head && head.length) {
      serverSocket.write(head);
    }
    // Bidirectional pipe
    serverSocket.pipe(clientSocket);
    clientSocket.pipe(serverSocket);
  });

  const fail = (err) => {
    try {
      clientSocket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    } catch {
      // ignore
    }
    clientSocket.destroy();
    serverSocket.destroy();
    if (process.env.HOST_PROXY_DEBUG) {
      console.error(`[host-proxy] tunnel fail ${hostname}:${port}`, err?.message || err);
    }
  };

  serverSocket.on("error", fail);
  clientSocket.on("error", () => serverSocket.destroy());
});

server.on("clientError", (err, socket) => {
  socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

server.listen(PORT, HOST, () => {
  console.log(`[host-proxy] listening on ${HOST}:${PORT}`);
});
