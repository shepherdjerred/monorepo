import { EnvValue } from "cdk8s-plus-31";
import { ERRORS_INGEST_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";

export const REPORTING_WORKER_COMPONENTS: readonly string[] = [
  "gateway",
  "home-worker",
  "reports-worker",
  "infra-worker",
  "repo-worker",
  "scout-worker",
  "discord-archive-worker",
  "glitter-context-worker",
  "billing-worker",
  "monarch-worker",
  "etcd-backup-worker",
  "central-workflows-candidate",
  "streambot-worker",
  "agent-worker",
  "promotion-worker",
  "renovate-proposal-worker",
  "merge-worker",
];

/**
 * Errors ingest egress. Delivery's retained workers carry
 * `component: central-workflows-retained-<build>`, which the component list
 * above cannot name, so the central-workflows family policy grants it too.
 */
export function errorsIngestEgressRule() {
  return {
    to: [ERRORS_INGEST_ENDPOINT.peer()],
    ports: [ERRORS_INGEST_ENDPOINT.tcp()],
  };
}

// The key is a public ingestion identifier, not an administrative credential.
export function temporalErrorReportingEnvironment() {
  return {
    BUGSINK_DSN: EnvValue.fromValue(
      `http://5631d27e8c23446cb988ff1c653fdb1c@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/12`,
    ),
  };
}
