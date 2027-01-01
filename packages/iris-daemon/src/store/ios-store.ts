import { Database } from "bun:sqlite";
import { open } from "node:fs/promises";
import path from "node:path";

export type AppleDevice = {
  readonly installationId: string;
  readonly token: string;
  readonly environment: "sandbox" | "production";
  readonly registrationId: string;
};

export type AppleActivity = AppleDevice & {
  readonly activityId: string;
  readonly sessionId: string;
  readonly messageId: string;
  readonly expiresAt: number;
};

type ShareReceipt = {
  readonly digest: string;
  readonly sessionId: string;
  readonly accepted: number;
};

export class IosSqliteStore {
  private readonly db: Database;
  private readonly registrationPath: string;
  private registrations: Database | undefined;

  constructor(db: Database, secretsDir: string) {
    this.db = db;
    this.registrationPath = path.join(secretsDir, "apns.sqlite");
    db.run(`
      CREATE TABLE IF NOT EXISTS ios_shares (
        share_id TEXT PRIMARY KEY,
        digest TEXT NOT NULL,
        session_id TEXT NOT NULL,
        accepted INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS ios_approval_routes (
        ref TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        approval_id TEXT NOT NULL UNIQUE
      );
    `);
  }

  // Keep device tokens out of chat backups and the agent's sandbox.
  async loadRegistrations(): Promise<void> {
    if (await Bun.file(this.registrationPath).exists()) {
      this.registrations ??= this.openRegistrations();
    }
  }

  private openRegistrations(): Database {
    const db = new Database(this.registrationPath);
    db.run(`
      CREATE TABLE IF NOT EXISTS apns_devices (
        installation_id TEXT PRIMARY KEY,
        token TEXT NOT NULL,
        environment TEXT NOT NULL CHECK(environment IN ('sandbox','production')),
        registration_id TEXT NOT NULL,
        UNIQUE (token, environment)
      );
      CREATE TABLE IF NOT EXISTS apns_activities (
        installation_id TEXT PRIMARY KEY,
        activity_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        token TEXT NOT NULL,
        environment TEXT NOT NULL CHECK(environment IN ('sandbox','production')),
        registration_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        UNIQUE (token, environment)
      );
    `);
    return db;
  }

  close(): void {
    this.registrations?.close();
  }

  getShare(id: string): ShareReceipt | null {
    return this.db
      .query<ShareReceipt, [string]>(
        "SELECT digest, session_id AS sessionId, accepted FROM ios_shares WHERE share_id = ?",
      )
      .get(id);
  }

  reserveShare(id: string, digest: string, sessionId: string): void {
    this.db
      .query(
        "INSERT INTO ios_shares (share_id, digest, session_id) VALUES (?, ?, ?)",
      )
      .run(id, digest, sessionId);
  }

  acceptShare(id: string): void {
    this.db
      .query("UPDATE ios_shares SET accepted = 1 WHERE share_id = ?")
      .run(id);
  }

  releaseShare(id: string): void {
    this.db
      .query("DELETE FROM ios_shares WHERE share_id = ? AND accepted = 0")
      .run(id);
  }

  approvalRef(sessionId: string, approvalId: string): string {
    const route = this.db
      .query<{ ref: string }, [string, string, string]>(
        `INSERT INTO ios_approval_routes (ref, session_id, approval_id) VALUES (?, ?, ?)
         ON CONFLICT (approval_id) DO UPDATE SET session_id = excluded.session_id
         RETURNING ref`,
      )
      .get(crypto.randomUUID(), sessionId, approvalId);
    if (route === null)
      throw new Error("Iris could not record an approval route.");
    return route.ref;
  }

  approvalRoute(ref: string) {
    return this.db
      .query<{ sessionId: string; approvalId: string }, [string]>(
        `SELECT session_id AS sessionId, approval_id AS approvalId
         FROM ios_approval_routes WHERE ref = ?`,
      )
      .get(ref);
  }

  private async ensureRegistrations(): Promise<Database> {
    if (this.registrations === undefined) {
      const file = await open(this.registrationPath, "a", 0o600);
      await file.close();
      this.registrations ??= this.openRegistrations();
    }
    return this.registrations;
  }

  async register(device: Omit<AppleDevice, "registrationId">): Promise<void> {
    const registrations = await this.ensureRegistrations();
    // A token can move to a new installation after a reinstall.
    registrations
      .query(`INSERT OR REPLACE INTO apns_devices
      (installation_id, token, environment, registration_id) VALUES (?, ?, ?, ?)`)
      .run(
        device.installationId,
        device.token,
        device.environment,
        crypto.randomUUID(),
      );
  }

  async registerActivity(
    activity: Omit<AppleActivity, "registrationId">,
  ): Promise<AppleActivity> {
    const db = await this.ensureRegistrations();
    const registrationId = crypto.randomUUID();
    // Rotation must preserve the original ActivityKit lifetime.
    const previous = this.activities(activity.sessionId).find(
      (item) =>
        item.installationId === activity.installationId &&
        item.activityId === activity.activityId,
    );
    const expiresAt = previous?.expiresAt ?? activity.expiresAt;
    const messageId = previous?.messageId ?? activity.messageId;
    db.query(
      `INSERT OR REPLACE INTO apns_activities (
          installation_id, activity_id, session_id, message_id, token, environment,
          registration_id, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      activity.installationId,
      activity.activityId,
      activity.sessionId,
      messageId,
      activity.token,
      activity.environment,
      registrationId,
      expiresAt,
    );
    return { ...activity, messageId, registrationId, expiresAt };
  }

  advanceActivities(
    sessionId: string,
    previousMessageId: string,
    nextMessageId: string,
  ): void {
    this.registrations
      ?.query(`UPDATE apns_activities SET message_id = ?
          WHERE session_id = ? AND message_id = ?`)
      .run(nextMessageId, sessionId, previousMessageId);
  }

  unregisterActivity(installationId: string, activityId: string): void {
    this.registrations
      ?.query(
        "DELETE FROM apns_activities WHERE installation_id = ? AND activity_id = ?",
      )
      .run(installationId, activityId);
  }

  pruneActivity(registrationId: string): void {
    this.registrations
      ?.query("DELETE FROM apns_activities WHERE registration_id = ?")
      .run(registrationId);
  }

  activities(sessionId?: string): AppleActivity[] {
    const db = this.registrations;
    if (db === undefined) return [];
    db.query("DELETE FROM apns_activities WHERE expires_at <= ?").run(
      Date.now(),
    );
    return db
      .query<AppleActivity, [string | null, string | null]>(
        `SELECT installation_id AS installationId, activity_id AS activityId,
           session_id AS sessionId, message_id AS messageId, token, environment,
           registration_id AS registrationId, expires_at AS expiresAt
         FROM apns_activities WHERE (? IS NULL OR session_id = ?)`,
      )
      .all(sessionId ?? null, sessionId ?? null);
  }

  unregister(installationId: string): void {
    this.registrations
      ?.query("DELETE FROM apns_devices WHERE installation_id = ?")
      .run(installationId);
  }

  prune(device: AppleDevice): void {
    // A delayed APNs rejection must not invalidate a newer registration.
    this.registrations
      ?.query("DELETE FROM apns_devices WHERE registration_id = ?")
      .run(device.registrationId);
  }

  devices(): AppleDevice[] {
    if (this.registrations === undefined) return [];
    return this.registrations
      .query<AppleDevice, []>(
        `SELECT installation_id AS installationId, token, environment, registration_id AS registrationId
       FROM apns_devices`,
      )
      .all();
  }
}
