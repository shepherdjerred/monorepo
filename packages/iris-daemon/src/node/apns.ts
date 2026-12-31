import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { connect, type ClientHttp2Session } from "node:http2";
import path from "node:path";
import { z } from "zod";
import type {
  AppleActivity,
  AppleDevice,
  IosSqliteStore,
} from "#src/store/ios-store.ts";

const Credentials = z.object({
  keyId: z.string().regex(/^[A-Z0-9]{10}$/u),
  teamId: z.string().regex(/^[A-Z0-9]{10}$/u),
  privateKeyPem: z.string().min(1),
});
const ApnsError = z.object({ reason: z.string() });
const AlertBody = {
  approval: "Iris needs your approval.",
  question: "Iris has a question for you.",
  plan: "A plan is ready for review.",
  heartbeat: "Iris has an update for you.",
  done: "Iris finished responding.",
  test: "Iris notifications are working.",
};
type Alert = {
  readonly kind: keyof typeof AlertBody;
  readonly sessionId: string;
  readonly badge?: number;
  readonly approvalId?: string;
};
export type ActivityContent = {
  readonly status: "running" | "needsYou" | "done" | "failed";
  readonly updatedAt: string;
};
type ProviderResponse = { readonly status: number; readonly reason?: string };
export type ApnsPost = (
  origin: string,
  headers: Record<string, string>,
  payload: string,
) => Promise<ProviderResponse>;

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function apnsOrigin(environment: AppleDevice["environment"]): string {
  return environment === "production"
    ? "https://api.push.apple.com"
    : "https://api.sandbox.push.apple.com";
}

function invalidToken(result: ProviderResponse): boolean {
  return (
    result.status === 410 ||
    (result.status === 400 &&
      (result.reason === "BadDeviceToken" ||
        result.reason === "DeviceTokenNotForTopic"))
  );
}

async function loadProviderToken(secretsDir: string) {
  const raw = await readFile(path.join(secretsDir, "apns.json"), "utf8");
  const { keyId, teamId, privateKeyPem } = Credentials.parse(JSON.parse(raw));
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("Expected APNs P-256 signing key");
  }
  const issued = Date.now();
  const header = encode({ alg: "ES256", kid: keyId });
  const claims = encode({ iss: teamId, iat: Math.floor(issued / 1000) });
  const unsigned = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(unsigned), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return { issued, value: `${unsigned}.${signature.toString("base64url")}` };
}

export class ApnsTransport {
  private readonly sessions = new Map<string, ClientHttp2Session>();

  private connection(origin: string): ClientHttp2Session {
    const existing = this.sessions.get(origin);
    if (existing !== undefined && !existing.closed && !existing.destroyed) {
      return existing;
    }
    const client = connect(origin);
    this.sessions.set(origin, client);
    const forget = () => {
      if (this.sessions.get(origin) === client) this.sessions.delete(origin);
    };
    client.on("error", () => {
      client.destroy();
    });
    client.on("close", forget);
    client.on("goaway", () => {
      forget();
      client.close();
    });
    return client;
  }

  readonly post: ApnsPost = (origin, headers, payload) =>
    new Promise((resolve, reject) => {
      const client = this.connection(origin);
      const stream = client.request(headers, {
        signal: AbortSignal.timeout(10_000),
      });
      let status = 0;
      let body = "";
      stream.setEncoding("utf8");
      stream.on("response", (response) => {
        status = Number(response[":status"]);
      });
      stream.on("data", (chunk: string) => {
        body += chunk;
      });
      stream.on("end", () => {
        try {
          if (status === 200) resolve({ status });
          else
            resolve({
              status,
              reason: ApnsError.parse(JSON.parse(body)).reason,
            });
        } catch {
          reject(new Error("Invalid response from Apple"));
        }
      });
      stream.on("error", reject);
      stream.on("close", () => {
        reject(new Error("APNs stream closed"));
      });
      stream.end(payload);
    });

  close(): void {
    for (const session of this.sessions.values()) session.destroy();
    this.sessions.clear();
  }
}

export class ApnsClient {
  private readonly transport = new ApnsTransport();
  private readonly devices: IosSqliteStore;
  private readonly secretsDir: string;
  private readonly post: ApnsPost;
  private provider: ReturnType<typeof loadProviderToken> | undefined;
  private readonly pendingActivities = new Map<string, Promise<boolean>>();

  constructor(devices: IosSqliteStore, secretsDir: string, post?: ApnsPost) {
    this.devices = devices;
    this.secretsDir = secretsDir;
    this.post = post ?? this.transport.post;
  }

  private async token(): Promise<string> {
    try {
      // Apple accepts a JWT for an hour and rate-limits token changes.
      const provider = (this.provider ??= loadProviderToken(this.secretsDir));
      const cached = await provider;
      if (
        provider === this.provider &&
        Date.now() - cached.issued >= 45 * 60_000
      ) {
        this.provider = loadProviderToken(this.secretsDir);
      }
      const token = await this.provider;
      return token.value;
    } catch {
      this.provider = undefined;
      throw new Error("APNs credentials are unavailable");
    }
  }

  async configured(): Promise<boolean> {
    try {
      await this.token();
      return true;
    } catch {
      return false;
    }
  }

  async send(device: AppleDevice, alert: Alert): Promise<boolean> {
    const { kind, sessionId, badge, approvalId } = alert;
    const approvalRef =
      kind === "approval" && approvalId !== undefined
        ? this.devices.approvalRef(sessionId, approvalId)
        : undefined;
    const result = await this.post(
      apnsOrigin(device.environment),
      {
        ":method": "POST",
        ":path": `/3/device/${device.token}`,
        authorization: `bearer ${await this.token()}`,
        "apns-topic": "red.sjer.iris",
        "apns-push-type": "alert",
        "content-type": "application/json",
      },
      JSON.stringify({
        aps: {
          alert: { title: "Iris", body: AlertBody[kind] },
          sound: "default",
          badge,
          ...(kind === "approval" ? { category: "IRIS_APPROVAL" } : {}),
        },
        kind,
        sessionId,
        approvalRef,
      }),
    );
    if (invalidToken(result)) {
      this.devices.prune(device);
    }
    if (result.status === 403 && result.reason === "ExpiredProviderToken") {
      this.provider = undefined;
    }
    return result.status === 200;
  }

  updateActivity(
    activity: AppleActivity,
    content: ActivityContent,
  ): Promise<boolean> {
    const key = `${activity.installationId}/${activity.activityId}`;
    const prior = this.pendingActivities.get(key);
    const send = async () => {
      try {
        try {
          await prior;
        } catch (error) {
          // A failed older update should not block a newer state.
          const kind = error instanceof Error ? error.name : "Unknown error";
          console.warn("[iris] Earlier Live Activity update failed", kind);
        }
        return await this.sendActivity(activity, content);
      } finally {
        if (this.pendingActivities.get(key) === pending)
          this.pendingActivities.delete(key);
      }
    };
    const pending = send();
    this.pendingActivities.set(key, pending);
    return pending;
  }

  private async sendActivity(
    activity: AppleActivity,
    content: ActivityContent,
  ): Promise<boolean> {
    const present = this.devices
      .activities(activity.sessionId)
      .some(
        (item) =>
          item.registrationId === activity.registrationId &&
          item.messageId === activity.messageId,
      );
    if (!present) return false;
    const end = content.status === "done" || content.status === "failed";
    const now = Math.floor(Date.now() / 1000);
    const result = await this.post(
      apnsOrigin(activity.environment),
      {
        ":method": "POST",
        ":path": `/3/device/${activity.token}`,
        authorization: `bearer ${await this.token()}`,
        "apns-topic": "red.sjer.iris.push-type.liveactivity",
        "apns-push-type": "liveactivity",
        "apns-priority": end || content.status === "needsYou" ? "10" : "5",
        "apns-expiration": String(Math.floor(activity.expiresAt / 1000)),
        "content-type": "application/json",
      },
      JSON.stringify({
        aps: {
          timestamp: now,
          event: end ? "end" : "update",
          "content-state": content,
          ...(end ? { "dismissal-date": now + 5 * 60 } : {}),
        },
      }),
    );
    if (invalidToken(result) || (end && result.status === 200)) {
      this.devices.pruneActivity(activity.registrationId);
    }
    if (result.status === 403 && result.reason === "ExpiredProviderToken") {
      this.provider = undefined;
    }
    return result.status === 200;
  }

  hasDevices(): boolean {
    return this.devices.devices().length > 0;
  }

  broadcast(alert: Alert): void {
    for (const device of this.devices.devices()) {
      Promise.resolve(this.send(device, alert)).catch((error: unknown) => {
        const kind = error instanceof Error ? error.name : "Unknown error";
        console.warn("[iris] APNs alert could not be delivered", kind);
      });
    }
  }

  close(): void {
    this.transport.close();
  }
}
