import { listenForServerErrors } from "@shepherdjerred/bugsink-config/testing";
import { expect, onTestFinished, test, vi } from "vitest";
import { DEFAULT_MAIL_SETTINGS } from "./config.ts";
import { startSmtpServer } from "./smtp-server.ts";
import { MailStore } from "./store.ts";
import { TlsCertificateLoader } from "./tls-loader.ts";

/** Sends each line after the previous reply, and returns the reply codes. */
async function converse(
  port: number,
  lines: readonly string[],
): Promise<string[]> {
  const codes: string[] = [];
  const { promise, resolve, reject } = Promise.withResolvers<string[]>();
  await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      data(socket, chunk) {
        codes.push(chunk.toString().trim().split("\r\n").at(-1) ?? "");
        const next = lines[codes.length - 1];
        if (next === undefined) {
          socket.end();
          resolve(codes.map((reply) => reply.slice(0, 3)));
        } else socket.write(`${next}\r\n`);
      },
      error: (_socket, error) => {
        reject(error);
      },
    },
  });
  return promise;
}

test("an unreadable certificate and a refused client are reported once each", async () => {
  const errors = listenForServerErrors();
  onTestFinished(errors.stop);
  const store = MailStore.open(":memory:");
  const server = startSmtpServer({
    hostname: "127.0.0.1",
    port: 0,
    smtpHostname: "mail.test",
    store,
    clients: {
      forum: {
        smtpUsername: "forum",
        smtpPassword: "fake-fake-fake",
        allowedFromDomains: ["example.com"],
      },
    },
    tlsLoader: new TlsCertificateLoader({
      certPath: "/nonexistent/tls.crt",
      keyPath: "/nonexistent/tls.key",
    }),
    getSettings: () =>
      Promise.resolve({
        ...DEFAULT_MAIL_SETTINGS,
        allowCleartextSmtpAuth: true,
      }),
    onMessageQueued: vi.fn(),
  });
  onTestFinished(() => {
    server.stop(true);
    store.close();
  });
  const wrong = Buffer.from("\0forum\0wrong-wrong").toString("base64");

  expect(
    await converse(server.port, [
      "EHLO test",
      "STARTTLS",
      "STARTTLS",
      `AUTH PLAIN ${wrong}`,
      `AUTH PLAIN ${wrong}`,
    ]),
  ).toEqual(["220", "250", "454", "454", "535", "535"]);

  const sent = await errors.sent();
  expect(sent).toMatchObject([
    { tags: { service: "mail", operation: "smtp-tls-cert-load" } },
    { tags: { service: "mail", operation: "smtp-auth" } },
  ]);
  expect(JSON.stringify(sent)).not.toContain("wrong-wrong");
});
