/** The parts of Prisma's connection delegate the ledger uses. */

import type {
  Account as PrismaAccount,
  ConnectorDriftEvent as PrismaConnectorDriftEvent,
  SyncConnection as PrismaSyncConnection,
} from "#generated/prisma/client.ts";

type PrismaSyncConnectionWithRelations = PrismaSyncConnection & {
  readonly accounts?: readonly PrismaAccount[];
  readonly driftEvents?: readonly PrismaConnectorDriftEvent[];
};

type PrismaConnectionState = {
  readonly status?: PrismaSyncConnection["status"];
  readonly lastSyncedAt?: Date | null;
  readonly lastError?: string | null;
};

export type SyncConnectionDelegate = {
  readonly findMany: (args?: {
    readonly include?: {
      readonly accounts?: boolean;
      readonly driftEvents?: boolean;
    };
    readonly orderBy?: { readonly provider: "asc" | "desc" };
  }) => Promise<PrismaSyncConnectionWithRelations[]>;
  readonly updateMany: (args: {
    readonly where: {
      readonly provider?: string;
      readonly status: { readonly not: "archived" };
    };
    readonly data: PrismaConnectionState;
  }) => Promise<{ readonly count: number }>;
  readonly findFirst: (args: {
    readonly where: { readonly id?: string; readonly externalId?: string };
  }) => Promise<PrismaSyncConnection | null>;
  readonly create: (args: {
    readonly data: PrismaConnectionState & {
      readonly provider: string;
      readonly displayName: string;
      readonly institutionName: string | null;
      readonly externalId: string;
    };
  }) => Promise<PrismaSyncConnection>;
  readonly update: (args: {
    readonly where: { readonly id: string };
    readonly data: PrismaConnectionState;
  }) => Promise<PrismaSyncConnection>;
};
