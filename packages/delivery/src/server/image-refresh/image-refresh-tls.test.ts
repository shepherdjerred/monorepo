import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { request } from "node:https";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { expect, test } from "vitest";
import {
  readProjectedCertificate,
  startImageRefreshTls,
} from "./image-refresh-tls.ts";

const name = "delivery-attestation.delivery.svc.cluster.local";
const path =
  "/api/v1/image-refresh/intents/c0c988d5-1111-4111-8111-111111111111/authorized-job";
const { join } = nodePath;
async function cert(directory: string, serial: number) {
  await mkdir(directory);
  const command = Bun.spawnSync({
    cmd: [
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-set_serial",
      String(serial),
      "-subj",
      `/CN=${name}`,
      "-addext",
      `subjectAltName=DNS:${name}`,
      "-keyout",
      join(directory, "tls.key"),
      "-out",
      join(directory, "tls.crt"),
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (command.exitCode !== 0)
    throw new Error("Unable to generate test TLS certificate");
}
function call(
  port: number,
  ca: Buffer,
  route: string,
  options: { method?: string; host?: string } = {},
) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        path: route,
        method: options.method ?? "GET",
        servername: name,
        ca,
        headers: {
          Host: options.host ?? name,
          Authorization: "Bearer test-only",
        },
        agent: false,
      },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on("data", (chunk: Uint8Array) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        response.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}
async function bunFetch(port: number, caPath: string, serverName: string) {
  const inheritedEnvironment: Record<string, string> = {};
  for (const [key, value] of Object.entries(Bun.env)) {
    if (typeof value === "string") inheritedEnvironment[key] = value;
  }
  const child = Bun.spawn(
    [
      "bun",
      "-e",
      `const response = await fetch(process.env.TEST_URL, {headers: {host: process.env.TEST_HOST}, tls: {serverName: process.env.TEST_SERVER_NAME}}); if (response.status !== 200) process.exit(2);`,
    ],
    {
      env: {
        ...inheritedEnvironment,
        NODE_EXTRA_CA_CERTS: caPath,
        TEST_URL: `https://127.0.0.1:${String(port)}${path}`,
        TEST_HOST: name,
        TEST_SERVER_NAME: serverName,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return child.exited;
}

test("TLS listener confines the route and reloads an atomically rotated certificate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "delivery-image-refresh-tls-"));
  let running: Awaited<ReturnType<typeof startImageRefreshTls>> | undefined;
  try {
    await cert(join(dir, "one"), 1);
    await cert(join(dir, "two"), 2);
    await symlink("one", join(dir, "..data"));
    await symlink("..data/tls.key", join(dir, "tls.key"));
    await symlink("..data/tls.crt", join(dir, "tls.crt"));
    await symlink("two", join(dir, "..next"));
    const oldCert = await readFile(join(dir, "one/tls.crt"));
    const newCert = await readFile(join(dir, "two/tls.crt"));
    let rotated: () => void = () => {
      throw new Error("Reload promise is not initialized");
    };
    let failed: (error: unknown) => void = () => {
      throw new Error("Reload promise is not initialized");
    };
    const reloaded = new Promise<void>((resolve, reject) => {
      rotated = resolve;
      failed = reject;
    });
    running = await startImageRefreshTls({
      directory: dir,
      hostname: "127.0.0.1",
      port: 0,
      dispatch: async (req) => new Response(req.headers.get("authorization")),
      onCertificateReload: () => rotated(),
      onRotationFailure: (error) => failed(error),
    });
    const address = running.server.address();
    if (address === null || typeof address === "string")
      throw new Error("Expected TCP listener");
    expect(
      await call(address.port, oldCert, path).catch((error: unknown) => {
        throw new Error(
          `initial TLS: ${error instanceof Error ? error.message : String(error)}`,
        );
      }),
    ).toEqual({ status: 200, body: "Bearer test-only" });
    const otherRoute = await call(address.port, oldCert, "/api/v1/overview");
    expect(otherRoute.status).toBe(404);
    const wrongMethod = await call(address.port, oldCert, path, {
      method: "POST",
    });
    expect(wrongMethod.status).toBe(404);
    const wrongHost = await call(address.port, oldCert, path, {
      host: "other.example",
    });
    expect(wrongHost.status).toBe(404);
    expect(await bunFetch(address.port, join(dir, "one/tls.crt"), name)).toBe(
      0,
    );
    expect(
      await bunFetch(address.port, join(dir, "two/tls.crt"), name),
    ).not.toBe(0);
    expect(
      await bunFetch(address.port, join(dir, "one/tls.crt"), "wrong.example"),
    ).not.toBe(0);
    await rename(join(dir, "..next"), join(dir, "..data"));
    await reloaded;
    const rotatedResponse = await call(address.port, newCert, path).catch(
      (error: unknown) => {
        throw new Error(
          `rotated TLS: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
    expect(rotatedResponse.status).toBe(200);
    await expect(call(address.port, oldCert, path)).rejects.toThrow();
  } finally {
    if (running !== undefined) await running.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("startup rotation is observed and an incomplete projection recovers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "delivery-image-refresh-startup-"));
  let running: Awaited<ReturnType<typeof startImageRefreshTls>> | undefined;
  try {
    await cert(join(dir, "one"), 11);
    await cert(join(dir, "two"), 12);
    await cert(join(dir, "four"), 14);
    await mkdir(join(dir, "incomplete"));
    await symlink("one", join(dir, "..data"));
    await symlink("two", join(dir, "..next"));
    await symlink("incomplete", join(dir, "..bad"));
    await symlink("four", join(dir, "..good"));
    const firstReload = Promise.withResolvers<undefined>();
    const failed = Promise.withResolvers<undefined>();
    const recovered = Promise.withResolvers<undefined>();
    let reloads = 0;
    running = await startImageRefreshTls({
      directory: dir,
      hostname: "127.0.0.1",
      port: 0,
      dispatch: async () => new Response("ok"),
      onInitialCertificateRead: async () =>
        rename(join(dir, "..next"), join(dir, "..data")),
      onCertificateReload: () => {
        if (++reloads === 1) firstReload.resolve(undefined);
        else recovered.resolve(undefined);
      },
      onRotationFailure: () => failed.resolve(undefined),
    });
    await firstReload.promise;
    const address = running.server.address();
    if (address === null || typeof address === "string")
      throw new Error("Expected TCP listener");
    const initialResponse = await call(
      address.port,
      await readFile(join(dir, "two/tls.crt")),
      path,
    );
    expect(initialResponse.status).toBe(200);
    await rename(join(dir, "..bad"), join(dir, "..data"));
    await failed.promise;
    await expect(
      call(address.port, await readFile(join(dir, "two/tls.crt")), path),
    ).rejects.toThrow();
    await rename(join(dir, "..good"), join(dir, "..data"));
    await recovered.promise;
    const recoveredResponse = await call(
      address.port,
      await readFile(join(dir, "four/tls.crt")),
      path,
    );
    expect(recoveredResponse.status).toBe(200);
  } finally {
    if (running !== undefined) await running.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("a removed projection revision is retried against the new revision", async () => {
  let revision = "/projection/old";
  const certificate = await readProjectedCertificate("/projection", {
    resolve: async () => revision,
    read: async (file) => {
      if (file === "/projection/old/tls.key") {
        revision = "/projection/new";
        throw new Error("old revision removed");
      }
      return Buffer.from(file);
    },
  });
  expect(certificate.key.toString()).toBe("/projection/new/tls.key");
  expect(certificate.cert.toString()).toBe("/projection/new/tls.crt");
});

test("a transient final reload failure recovers after restart without another projection event", async () => {
  const dir = await mkdtemp(join(tmpdir(), "delivery-tls-restart-"));
  let running: Awaited<ReturnType<typeof startImageRefreshTls>> | undefined;
  try {
    await cert(join(dir, "one"), 21);
    await cert(join(dir, "two"), 22);
    await symlink("one", join(dir, "..data"));
    await symlink("two", join(dir, "..next"));
    const failed = Promise.withResolvers<undefined>();
    let failRead = false;
    const options = {
      directory: dir,
      hostname: "127.0.0.1",
      port: 0,
      dispatch: async () => new Response("ok"),
      onRotationFailure: () => failed.resolve(undefined),
    };
    running = await startImageRefreshTls({
      ...options,
      readCertificate: async () => {
        if (failRead) throw new Error("transient read failure");
        return readProjectedCertificate(dir);
      },
    });
    failRead = true;
    await rename(join(dir, "..next"), join(dir, "..data"));
    await failed.promise;
    expect(running.server.listening).toBe(false);
    await running.close();
    running = await startImageRefreshTls(options);
    const address = running.server.address();
    if (address === null || typeof address === "string")
      throw new Error("Expected TCP listener");
    const response = await call(
      address.port,
      await readFile(join(dir, "two/tls.crt")),
      path,
    );
    expect(response.status).toBe(200);
  } finally {
    if (running !== undefined) await running.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
