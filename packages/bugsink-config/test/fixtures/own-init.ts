import * as Sentry from "@sentry/bun";
import {
  flushServerErrors,
  reportingOptionsFromEnv,
  reportRepeatingFailure,
} from "@shepherdjerred/bugsink-config/server";

// How Hub, Feeds and Storm Brain start the SDK.
Sentry.init(reportingOptionsFromEnv());
for (const error of [new Error("cluster unreachable"), new Error("again")])
  reportRepeatingFailure("discovery_failed", error, {
    operation: "discovery-poll",
  });
await flushServerErrors();
