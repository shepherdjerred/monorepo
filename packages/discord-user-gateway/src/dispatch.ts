import {
  GuildCreateDataSchema,
  GuildDeleteDataSchema,
  ReadyDataSchema,
  formatUserTag,
  type GatewayUser,
  type GuildCacheView,
} from "./protocol.ts";

/**
 * Holds hydrated Gateway v9 session identity, sequence cursor, and guild
 * membership, separated from socket/timer orchestration.
 */
export class GatewaySessionState {
  readonly guildIdSet = new Set<string>();
  user: GatewayUser | null = null;
  sessionId: string | null = null;
  resumeGatewayUrl: string | null = null;
  lastSequence: number | null = null;

  createGuildCacheView(): GuildCacheView {
    const guildIds = this.guildIdSet;
    return {
      get size(): number {
        return guildIds.size;
      },
      has: (guildId: string) => guildIds.has(guildId),
      keys: () => guildIds.keys(),
    };
  }

  guildIds(): readonly string[] {
    return [...this.guildIdSet];
  }

  applyReady(
    data: unknown,
  ): { readonly ok: true } | { readonly ok: false; readonly error: Error } {
    const parsed = ReadyDataSchema.safeParse(data);
    if (!parsed.success) {
      return {
        ok: false,
        error: new Error(`Invalid READY payload: ${parsed.error.message}`),
      };
    }
    const {
      user,
      session_id: sessionId,
      resume_gateway_url: resumeUrl,
      guilds,
    } = parsed.data;
    this.user = {
      id: user.id,
      username: user.username,
      tag: formatUserTag(user),
      mfaEnabled: user.mfa_enabled ?? false,
    };
    this.sessionId = sessionId;
    this.resumeGatewayUrl = resumeUrl ?? null;
    this.guildIdSet.clear();
    for (const guild of guilds) {
      this.guildIdSet.add(guild.id);
    }
    return { ok: true };
  }

  applyGuildCreate(data: unknown): void {
    const parsed = GuildCreateDataSchema.safeParse(data);
    if (parsed.success) {
      this.guildIdSet.add(parsed.data.id);
    }
  }

  applyGuildDelete(data: unknown): void {
    const parsed = GuildDeleteDataSchema.safeParse(data);
    if (parsed.success && parsed.data.unavailable !== true) {
      this.guildIdSet.delete(parsed.data.id);
    }
  }

  clearSession(): void {
    this.sessionId = null;
    this.resumeGatewayUrl = null;
    this.lastSequence = null;
  }

  resetAll(): void {
    this.clearSession();
    this.user = null;
    this.guildIdSet.clear();
  }
}
