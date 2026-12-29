export type ConsumerScope = "read_only" | "read_move_only";

export type ConsumerId = "finance" | "antispam" | (string & {});

export type ConsumerTokenRecord = {
  readonly id: string;
  readonly consumerId: ConsumerId;
  readonly tokenHash: string;
  readonly scope: ConsumerScope;
  readonly revokedAt: Date | null;
};

export type AuthenticatedConsumer = {
  readonly consumerId: ConsumerId;
  readonly scope: ConsumerScope;
};

export class InsufficientScopeError extends Error {
  readonly requiredScope: ConsumerScope;
  readonly actualScope: ConsumerScope;

  constructor(actualScope: ConsumerScope, requiredScope: ConsumerScope) {
    super(
      `Consumer scope "${actualScope}" cannot perform action requiring "${requiredScope}"`,
    );
    this.name = "InsufficientScopeError";
    this.actualScope = actualScope;
    this.requiredScope = requiredScope;
  }
}

export function hashBearerToken(rawToken: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(rawToken);
  return hasher.digest("hex");
}

export function extractBearerToken(
  authorizationHeader: string | null | undefined,
): string | null {
  if (authorizationHeader === null || authorizationHeader === undefined) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/iu.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

export type ConsumerTokenStore = {
  readonly findByTokenHash: (
    tokenHash: string,
  ) => Promise<ConsumerTokenRecord | undefined>;
};

export class InMemoryConsumerTokenStore implements ConsumerTokenStore {
  private readonly tokens = new Map<string, ConsumerTokenRecord>();

  registerPlaintextToken(params: {
    readonly consumerId: ConsumerId;
    readonly rawToken: string;
    readonly scope: ConsumerScope;
    readonly revokedAt?: Date | null;
  }): ConsumerTokenRecord {
    const tokenHash = hashBearerToken(params.rawToken);
    const record: ConsumerTokenRecord = {
      id: crypto.randomUUID(),
      consumerId: params.consumerId,
      tokenHash,
      scope: params.scope,
      revokedAt: params.revokedAt ?? null,
    };
    this.tokens.set(tokenHash, record);
    return record;
  }

  revokeByPlaintextToken(rawToken: string): void {
    const tokenHash = hashBearerToken(rawToken);
    const existing = this.tokens.get(tokenHash);
    if (existing !== undefined) {
      this.tokens.set(tokenHash, { ...existing, revokedAt: new Date() });
    }
  }

  findByTokenHash(tokenHash: string): Promise<ConsumerTokenRecord | undefined> {
    return Promise.resolve(this.tokens.get(tokenHash));
  }
}

export async function verifyBearerToken(
  authorizationHeader: string | null | undefined,
  tokenStore: ConsumerTokenStore,
): Promise<AuthenticatedConsumer | null> {
  const rawToken = extractBearerToken(authorizationHeader);
  if (rawToken === null) {
    return null;
  }
  const record = await tokenStore.findByTokenHash(hashBearerToken(rawToken));
  if (record === undefined || record.revokedAt !== null) {
    return null;
  }
  return {
    consumerId: record.consumerId,
    scope: record.scope,
  };
}

export function hasMoveScope(consumer: AuthenticatedConsumer): boolean {
  return consumer.scope === "read_move_only";
}

export function assertMoveScope(consumer: AuthenticatedConsumer): void {
  if (!hasMoveScope(consumer)) {
    throw new InsufficientScopeError(consumer.scope, "read_move_only");
  }
}
