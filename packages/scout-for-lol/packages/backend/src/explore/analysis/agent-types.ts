import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import type {
  CoachGameContext,
  DiscordAccountId,
  DiscordChannelId,
  ExploreMessage,
  ExploreStreamEvent,
  ScoutUserId,
} from "@scout-for-lol/data";
import type { LlmSubject } from "@shepherdjerred/llm-observability/subject";
import type { ExplorePool } from "#src/config/explore-policy-definition.ts";
import type { OwnedRiotAccount } from "#src/database/tenancy/scope.ts";
import type { ExploreSurface } from "#src/explore/surface.ts";
import type { ToolPayloadCapture } from "#src/explore/inspection/tool-payloads.ts";

export type ExploreQuestionImage = {
  readonly mediaType: "image/png" | "image/jpeg" | "image/webp";
  readonly bytes: Uint8Array;
};

export type ExploreAgentParams = {
  /** Replays retain complete evidence locally; hosted turns use the database sink. */
  captureToolPayload?: ToolPayloadCapture;
  model?: string;
  runId: string;
  conversationId: string;
  /**
   * Who this turn is being answered for. Required rather than optional: an
   * Explore turn always has an asker, and an optional field would quietly
   * produce unattributed spend the first time a caller forgot it.
   */
  subject: LlmSubject;
  question: string;
  /**
   * Images attached to the current question, already read and verified.
   * Earlier turns' images are not resent; history marks where they were.
   */
  images?: readonly ExploreQuestionImage[];
  /** Prior turns of this conversation, oldest first. */
  history: ExploreMessage[];
  /**
   * The asker's Discord servers. Alias resolution, profile links and
   * server-specific tools stay bounded to servers this person belongs to.
   */
  guildIds: DiscordGuildId[];
  /**
   * The asker's account: owns this conversation, its spending, and the
   * recordings, verified Riot accounts and challenge runs the tools read.
   */
  ownerId: ScoutUserId;
  /**
   * The asker on Discord: which server player they are, what they may do in
   * those servers, and who dares, reports and subscriptions are made as.
   * Null for a `solo` asker with no Discord.
   */
  requesterId: DiscordAccountId | null;
  /**
   * `solo` for someone who shares no server: they get no server tools, and
   * "my games" is `ownAccounts` rather than a server's name for them. It is
   * also the allowance the turn spends.
   */
  pool: ExplorePool;
  /** The Riot accounts a `solo` asker proved are theirs; empty for others. */
  ownAccounts: readonly OwnedRiotAccount[];
  /** Discord-originated dare drafts keep the invoking channel as metadata. */
  originChannelId: DiscordChannelId | null;
  /**
   * Which product surface this turn is answered on. It changes delivery and
   * how permissions are learned, never which tools exist; see
   * `explore/surface.ts`.
   */
  surface: ExploreSurface;
  /**
   * The game the asker is in, as the coach policy projected it for this turn
   * alone: the sections it let through, never anything it withheld. Absent
   * for a turn that carried none. Earlier turns' contexts are not replayed.
   */
  coach?: CoachGameContext | null;
  /** Optional browser IANA timezone from the web client. */
  browserTimezone?: string | null;
  abortSignal: AbortSignal;
  emit: (event: ExploreStreamEvent) => void | Promise<void>;
};
