import type { Socket, SocketHandler } from "bun";
import type { AuthenticatedMailClient, MailClientsMap } from "./auth.ts";
import type { MailSettings } from "./config.ts";
import type { MailMetrics } from "./metrics.ts";
import type { MailRepository } from "./store-types.ts";
import type { TlsCertificateLoader } from "./tls-loader.ts";

export type SmtpSessionMode =
  | "command"
  | "auth_plain"
  | "auth_login_user"
  | "auth_login_pass"
  | "data";

export type SmtpSession = {
  isTls: boolean;
  closed: boolean;
  upgradingTls: boolean;
  processing: boolean;
  mode: SmtpSessionMode;
  helo: string | null;
  authenticatedClient: AuthenticatedMailClient | null;
  pendingLoginUsername: string | null;
  mailFrom: string | null;
  rcptTo: string[];
  buffer: Buffer;
  dataOverflow: boolean;
  writeQueue: Buffer[];
};

export type SmtpServerContext = {
  readonly smtpHostname: string;
  readonly store: MailRepository;
  readonly clients: MailClientsMap;
  readonly tlsLoader?: TlsCertificateLoader;
  readonly getSettings: () => Promise<MailSettings>;
  readonly onMessageQueued: () => void;
  readonly metrics?: MailMetrics;
  readonly now: () => Date;
  readonly getTlsHandlers: () => SocketHandler<SmtpSession>;
};

export function createSmtpSession(isTls: boolean): SmtpSession {
  return {
    isTls,
    closed: false,
    upgradingTls: false,
    processing: false,
    mode: "command",
    helo: null,
    authenticatedClient: null,
    pendingLoginUsername: null,
    mailFrom: null,
    rcptTo: [],
    buffer: Buffer.alloc(0),
    dataOverflow: false,
    writeQueue: [],
  };
}

export function flushSmtpWrites(
  socket: Socket<SmtpSession>,
  session: SmtpSession,
): void {
  while (session.writeQueue.length > 0 && !session.closed) {
    const head = session.writeQueue[0];
    if (head === undefined) {
      break;
    }
    const written = socket.write(head);
    if (written >= head.length) {
      session.writeQueue.shift();
    } else {
      if (written > 0) {
        session.writeQueue[0] = head.subarray(written);
      }
      break;
    }
  }
}

export function sendSmtpReply(
  socket: Socket<SmtpSession>,
  session: SmtpSession,
  reply: string,
): void {
  if (session.closed) {
    return;
  }
  session.writeQueue.push(Buffer.from(reply, "utf8"));
  flushSmtpWrites(socket, session);
}
