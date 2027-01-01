import { Database } from "bun:sqlite";
import { open } from "node:fs/promises";
import path from "node:path";

export type AppleDevice = {
  readonly installationId: string;
  readonly token: string;
  readonly environment: "sandbox" | "production";
  readonly registrationId: string;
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

  async register(device: Omit<AppleDevice, "registrationId">): Promise<void> {
    if (this.registrations === undefined) {
      const file = await open(this.registrationPath, "a", 0o600);
      await file.close();
      this.registrations ??= this.openRegistrations();
    }
    // A token can move to a new installation after a reinstall.
    this.registrations
      .query(`INSERT OR REPLACE INTO apns_devices
      (installation_id, token, environment, registration_id) VALUES (?, ?, ?, ?)`)
      .run(
        device.installationId,
        device.token,
        device.environment,
        crypto.randomUUID(),
      );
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
