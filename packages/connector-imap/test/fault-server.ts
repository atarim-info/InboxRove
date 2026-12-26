import { once } from "node:events";
import net from "node:net";
import tls from "node:tls";

export interface FaultServerOptions {
  readonly greeting?: string;
  readonly capabilities?: string;
  /** The answer after the tag. Without a value, the server accepts the command. */
  readonly answers?: Readonly<Record<string, string>>;
  /** The server does not answer these commands. "GREETING" stops the first line. */
  readonly silentFor?: readonly string[];
  /** The server closes the connection at this command. */
  readonly closeAt?: string;
  readonly certificate?: { readonly key: string; readonly cert: string };
}

/** A small IMAP server that can give each kind of failure. */
export async function startFaultServer(options: FaultServerOptions = {}) {
  const { answers = {}, silentFor = [], capabilities = "NAMESPACE" } = options;
  const lines: string[] = [];
  const sockets = new Set<net.Socket>();
  const untagged: Record<string, string> = {
    CAPABILITY: `* CAPABILITY IMAP4rev1 ${capabilities}\r\n`,
    NAMESPACE: '* NAMESPACE (("" "/")) NIL NIL\r\n',
    EXAMINE: "* 0 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n",
  };
  const accept = (socket: net.Socket): void => {
    socket.on("error", () => socket.destroy());
    if (!silentFor.includes("GREETING")) socket.write(options.greeting ?? "* OK ready\r\n");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      const complete = buffer.split("\r\n");
      buffer = complete.pop() ?? "";
      for (const line of complete) {
        const [tag = "", command = ""] = line.split(" ");
        lines.push(line.slice(tag.length + 1));
        if (options.closeAt === command) socket.destroy();
        else if (!silentFor.includes(command)) {
          const answer = answers[command];
          socket.write(
            answer ? `${tag} ${answer}\r\n` : `${untagged[command] ?? ""}${tag} OK done\r\n`,
          );
        }
      }
    });
  };
  const server = options.certificate
    ? tls.createServer(options.certificate, accept)
    : net.createServer(accept);
  server.on("connection", (socket: net.Socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("tlsClientError", () => undefined);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    lines,
    port: (server.address() as net.AddressInfo).port,
    openConnections: () => sockets.size,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, "close");
    },
  };
}
