import configuration, {
  type Environment,
  type ProductAnalyticsConfiguration,
} from "#src/configuration.ts";
import { createLogger } from "#src/logger.ts";
import {
  productAnalyticsEventsTotal,
  productAnalyticsFailuresTotal,
} from "#src/metrics/product-analytics.ts";
import { getErrorMessage } from "#src/utils/errors.ts";
import { createAnalyticsNodeClient } from "@shepherdjerred/analytics-client/node";
import type { ScoutDesktopEvent } from "@scout-for-lol/data";
import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import { createHash } from "node:crypto";

const logger = createLogger("product-analytics");

export type InstallKind = "first" | "reinstall";
export type MemberCountBucket =
  | "1-10"
  | "11-50"
  | "51-250"
  | "251-1000"
  | "1001+";
export type SubscriptionSurface = "discord" | "web";
/**
 * The closed set of feature tips, owned here because `analytics/` may not
 * depend on the domain and every event property must be a bounded union. The
 * tips catalog derives its key type from this, so the two cannot drift.
 */
export type FeatureTipKey =
  | "competitions"
  | "scheduled-reports"
  | "queue-filters"
  | "track-more-players"
  | "hall-of-fame"
  | "duels"
  | "dares";
/** Where a feature tip was appended. */
export type FeatureTipSurface = "postmatch" | "prematch";
export type CoreOutputKind =
  | "prematch"
  | "postmatch"
  | "report_scheduled"
  | "report_manual"
  | "competition_started"
  | "competition_ended"
  | "competition_leaderboard"
  | "pairing_weekly";
export type RemovalActivationState =
  | "installed_only"
  | "configured"
  | "activated";
export type TenureBucket = "<1d" | "1-6d" | "7-29d" | "30-89d" | "90d+";
export type AttributionSurface =
  | "guild_picker"
  | "marketing_home"
  | "onboarding_wizard";
export type AttributionTiming = "before_gateway" | "after_gateway";
export type DiscordCommandName =
  | "help"
  | "setup"
  | "status"
  | "invite"
  | "docs"
  | "track"
  | "list"
  | "dare"
  | "scout";
/**
 * Closed set of subcommand names for `/scout`. An unrecognized subcommand drops the property, never mints a new
 * value — same policy as the command names themselves.
 */
export type DiscordCommandSubcommand = "ask" | "join" | "leave";
export type DiscordCommandStatus = "success" | "error";
/** Hey Scout turn outcomes; the closed set is the whole analytics vocabulary. */
export type VoiceQuestionOutcome =
  | "answered"
  | "busy"
  | "bare-wake"
  | "transcript-rejected"
  | "rate-limited"
  | "interrupted"
  | "error";

export type ProductAnalyticsEventOptions = {
  timestamp?: Date | undefined;
  uuid?: string | undefined;
};

type ProductAnalyticsEventProperties = {
  guild_installed: {
    install_kind: InstallKind;
    member_count_bucket: MemberCountBucket;
  };
  first_subscription_created: { surface: SubscriptionSurface };
  core_output_delivered: { output_kind: CoreOutputKind };
  feature_tip_shown: { tip_key: FeatureTipKey; surface: FeatureTipSurface };
  first_core_output_delivered: { output_kind: CoreOutputKind };
  guild_removed: {
    activation_state: RemovalActivationState;
    tenure_bucket: TenureBucket;
  };
  discord_command_used: {
    command_name: DiscordCommandName;
    status: DiscordCommandStatus;
    subcommand?: DiscordCommandSubcommand | undefined;
  };
  /**
   * One delivered Hall of Fame record-break announcement. `records` is the
   * number of record cells the match broke — a bounded count, never record
   * ids or holder identity.
   */
  hall_record_broken: {
    records: number;
  };
  guild_install_attributed: {
    attribution_surface: AttributionSurface;
    attribution_timing: AttributionTiming;
    entry_referrer_domain?: string | undefined;
    utm_source?: string | undefined;
    utm_medium?: string | undefined;
    utm_campaign?: string | undefined;
    pinterest_attribution_version?: 1 | undefined;
  };
  /**
   * One Hey Scout wake that reached the cloud gate. Privacy contract: guild
   * identity (via the shared `guild_id` property), the grounded champion and
   * ability slot when a lookup resolved one, the outcome, and wake-to-reply
   * latency. Never transcript text, never audio, never speaker identity.
   * `wake_to_reply_seconds` marks the FIRST assistant audio handed to the
   * reply sink and is absent for turns that produced no reply audio.
   */
  voice_question_asked: {
    outcome: VoiceQuestionOutcome;
    wake_to_reply_seconds?: number | undefined;
    champion?: string | undefined;
    ability_slot?: string | undefined;
  };
};

export type ProductAnalyticsEvent = {
  [EventName in keyof ProductAnalyticsEventProperties]: {
    event: EventName;
    properties: ProductAnalyticsEventProperties[EventName];
  };
}[keyof ProductAnalyticsEventProperties];

export type AnalyticsInstallation = {
  analyticsInstallationId: string;
  analyticsLifecycleTracked: boolean;
  /**
   * Discord guild id, sent as the `guild_id` property. `analyticsInstallationId`
   * rotates on reinstall by design, so it answers "how does one installation
   * behave"; `guild_id` is stable across reinstalls and answers "how does one
   * server behave over its whole history". Both are needed, and they are not
   * interchangeable.
   */
  serverId: DiscordGuildId;
};

type CaptureProperties = Record<string, string | number | boolean>;

export type ProductAnalyticsTransport = {
  capture: (message: {
    distinctId: string;
    event: string;
    properties: CaptureProperties;
    disableGeoip: boolean;
    timestamp?: Date;
    uuid?: string;
  }) => void;
  flush?: () => Promise<void>;
  shutdown: () => Promise<void>;
};

/**
 * Who a desktop client event is about: the device owner, never their Discord
 * account id. The id is only an input to a one-way digest scoped to this site,
 * so one person is one analytics identity across their devices and the
 * Discord id cannot be recovered from analytics.
 */
export type DesktopAnalyticsOwner = { ownerId: string };

export type ProductAnalytics = {
  /**
   * One event sent by the desktop client. Properties are the validated,
   * bounded-enum set from the shared desktop event contract plus the client's
   * app version; there is no guild, no device id and no free text.
   */
  captureDesktop: (
    owner: DesktopAnalyticsOwner,
    event: ScoutDesktopEvent,
  ) => void;
  capture: (
    installation: AnalyticsInstallation,
    event: ProductAnalyticsEvent,
    options?: ProductAnalyticsEventOptions,
  ) => void;
  flush?: () => Promise<boolean>;
  shutdown: () => Promise<void>;
};

type CapturePropertyValue = string | number | boolean | undefined;

type CaptureInput = {
  distinctId: string;
  serverId: DiscordGuildId;
  event: ProductAnalyticsEvent;
  eventOptions?: ProductAnalyticsEventOptions | undefined;
  additionalProperties?: Record<string, CapturePropertyValue>;
};

function omitUndefinedProperties(
  properties: Record<string, CapturePropertyValue>,
): CaptureProperties {
  const result: CaptureProperties = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

function createAnalyticsTransport(
  analyticsConfiguration: ProductAnalyticsConfiguration,
): ProductAnalyticsTransport {
  const client = createAnalyticsNodeClient({
    ingestUrl: analyticsConfiguration.apiHost,
    siteKey: analyticsConfiguration.siteKey,
    writeToken: analyticsConfiguration.projectToken,
    // These captures originate from Discord gateway events and background
    // database/delivery workflows, never from an end-user request, and the
    // transport supplies no `$ip`. GeoIP would therefore describe this
    // backend's own egress location — one datacenter, identical on every
    // event — and label it as the guild's, which is worse than no geography.
    disableGeoip: true,
    flushAt: 20,
    flushIntervalMs: 10_000,
    onError: (error: unknown) => {
      productAnalyticsFailuresTotal.inc({ operation: "sdk" });
      logger.error("Analytics SDK delivery error", getErrorMessage(error));
    },
  });

  return {
    capture(message) {
      client.capture({
        distinctId: message.distinctId,
        event: message.event,
        properties: message.properties,
        disableGeoip: message.disableGeoip,
        timestamp: message.timestamp,
        insertId: message.uuid,
      });
    },
    flush() {
      return client.flush();
    },
    async shutdown() {
      await client.shutdown();
    },
  };
}

export function createProductAnalytics(options: {
  analyticsConfiguration: ProductAnalyticsConfiguration | undefined;
  environment: Environment;
  version: string;
  transport?: ProductAnalyticsTransport;
}): ProductAnalytics {
  if (options.analyticsConfiguration === undefined) {
    return {
      capture() {
        return;
      },
      captureDesktop() {
        return;
      },
      shutdown() {
        return Promise.resolve();
      },
    };
  }

  const analyticsConfiguration = options.analyticsConfiguration;
  const transport =
    options.transport ?? createAnalyticsTransport(analyticsConfiguration);

  const capture = ({
    distinctId,
    serverId,
    event,
    eventOptions,
    additionalProperties = {},
  }: CaptureInput): boolean => {
    try {
      const metadata: { timestamp?: Date; uuid?: string } = {};
      if (eventOptions?.timestamp !== undefined) {
        metadata.timestamp = eventOptions.timestamp;
      }
      if (eventOptions?.uuid !== undefined) {
        metadata.uuid = eventOptions.uuid;
      }
      const message = {
        distinctId,
        event: event.event,
        disableGeoip: true,
        properties: omitUndefinedProperties({
          ...event.properties,
          ...additionalProperties,
          ...(eventOptions?.uuid === undefined
            ? {}
            : { $insert_id: eventOptions.uuid }),
          guild_id: serverId,
          stage: options.environment,
          site_key: analyticsConfiguration.siteKey,
          site_hostname: analyticsConfiguration.siteHostname,
          source: "scout-backend",
          version: options.version,
        }),
        ...metadata,
      };
      transport.capture(message);
      productAnalyticsEventsTotal.inc({ event: event.event });
      return true;
    } catch (error) {
      productAnalyticsFailuresTotal.inc({ operation: "capture" });
      logger.error(
        `Failed to enqueue ${event.event} product analytics event`,
        getErrorMessage(error),
      );
      return false;
    }
  };

  return {
    captureDesktop(owner, event) {
      const eventName = `desktop_${event.event}`;
      try {
        const ownerKey = createHash("sha256")
          .update(
            `scout-desktop-owner:${analyticsConfiguration.siteKey}:${owner.ownerId}`,
          )
          .digest("hex")
          .slice(0, 32);
        transport.capture({
          distinctId: `${analyticsConfiguration.siteKey}:desktop-owner:${ownerKey}`,
          event: eventName,
          disableGeoip: true,
          properties: {
            ...event.properties,
            app_version: event.appVersion,
            stage: options.environment,
            site_key: analyticsConfiguration.siteKey,
            site_hostname: analyticsConfiguration.siteHostname,
            source: "scout-desktop",
            version: options.version,
          },
        });
        productAnalyticsEventsTotal.inc({ event: eventName });
      } catch (error) {
        productAnalyticsFailuresTotal.inc({ operation: "capture" });
        logger.error(
          `Failed to enqueue ${eventName} product analytics event`,
          getErrorMessage(error),
        );
      }
    },
    capture(installation, event, eventOptions) {
      capture({
        distinctId: `${analyticsConfiguration.siteKey}:guild-install:${installation.analyticsInstallationId}`,
        serverId: installation.serverId,
        event,
        eventOptions,
        additionalProperties: {
          lifecycle_cohort: installation.analyticsLifecycleTracked
            ? "tracked"
            : "legacy",
        },
      });
    },
    async flush() {
      try {
        await transport.flush?.();
        return true;
      } catch (error) {
        productAnalyticsFailuresTotal.inc({ operation: "flush" });
        logger.error(
          "Failed to flush product analytics events",
          getErrorMessage(error),
        );
        return false;
      }
    },
    async shutdown() {
      try {
        await transport.shutdown();
      } catch (error) {
        productAnalyticsFailuresTotal.inc({ operation: "shutdown" });
        logger.error(
          "Failed to flush product analytics during shutdown",
          getErrorMessage(error),
        );
      }
    },
  };
}

let sharedProductAnalytics: ProductAnalytics | undefined;

export function getProductAnalytics(): ProductAnalytics {
  if (sharedProductAnalytics === undefined) {
    try {
      sharedProductAnalytics = createProductAnalytics({
        analyticsConfiguration: configuration.productAnalytics,
        environment: configuration.environment,
        version: configuration.version,
      });
    } catch (error) {
      productAnalyticsFailuresTotal.inc({ operation: "initialize" });
      logger.error(
        "Failed to initialize product analytics; analytics disabled",
        getErrorMessage(error),
      );
      sharedProductAnalytics = createProductAnalytics({
        analyticsConfiguration: undefined,
        environment: configuration.environment,
        version: configuration.version,
      });
    }
  }
  return sharedProductAnalytics;
}

export async function shutdownProductAnalytics(): Promise<void> {
  if (sharedProductAnalytics !== undefined) {
    await sharedProductAnalytics.shutdown();
  }
}
