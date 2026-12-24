import {
  Banner,
  ButtonLink,
  Chip,
  CopyButton,
  DescriptionList,
  Section,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { CATALOG_CORE } from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import type { ClusterFacet } from "@shepherdjerred/ops-model/facets.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { ExternalLinkIcon } from "lucide-react";
import { useMemo } from "react";

import { useOptionalFacet } from "./platform-facet.tsx";
import type { ServiceDetail } from "#shared/ops-schema";
import "#client/ops/new-service/new-service-page.css";

export type DeliveryEnvironmentReadiness = {
  readonly id: string;
  readonly argoApp: string | undefined;
  readonly automatic: boolean;
  readonly approvalPolicy: "none" | "required";
  readonly declaredRecipeRevisionId: string;
  readonly declaredConfigurationRevisionId: string;
  readonly acceptedRecipeRevisionId: string | null;
  readonly acceptedConfigurationRevisionId: string | null;
  readonly recipeStatus: "accepted" | "pending-rebind" | "unknown";
  readonly configStatus: "accepted" | "pending-rebind" | "unknown";
  readonly argoSyncStatus: string | null;
  readonly argoHealthStatus: string | null;
  readonly pendingApprovals: readonly string[];
  readonly inboundEdges: readonly {
    readonly prerequisite: string;
    readonly rule: string;
    readonly blocked: boolean;
  }[];
};

export type ServiceDeliveryReadiness = {
  readonly serviceId: string;
  readonly isPreparedInactive: boolean;
  readonly environments: readonly DeliveryEnvironmentReadiness[];
  readonly pendingApprovalsTotal: number;
  readonly blockedEdgesTotal: number;
};

type EnvironmentBuildContext = {
  readonly detail: ServiceDetail;
  readonly argoByApp: ReadonlyMap<string, ClusterFacet["argoApps"][number]>;
  readonly degradedApps: ReadonlySet<string>;
  readonly approvalSignals: readonly ServiceDetail["signals"][number][];
  readonly envCount: number;
};

function readStringAttr(
  attributes: Readonly<Record<string, string | number | boolean>>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const val = attributes[key];
    if (typeof val === "string" && val.length > 0) return val;
  }
  return null;
}

function argoAppsForEnvironment(envId: string): readonly string[] {
  const apps = new Set<string>();
  const delegations = CATALOG_CORE.legacy?.deliveryDelegations ?? {};
  for (const [appName, delegatedEnv] of Object.entries(delegations)) {
    if (delegatedEnv === envId) apps.add(appName);
  }
  const [serviceId] = envId.split("/");
  const svc = CATALOG_CORE.services.find((item) => item.id === serviceId);
  for (const app of svc?.ops?.argoApps ?? []) apps.add(app);
  if (serviceId !== undefined) apps.add(serviceId);
  return [...apps];
}

function argoAppForEnvironment(envId: string): string | undefined {
  return argoAppsForEnvironment(envId)[0];
}

function revisionStatus(
  declared: string,
  accepted: string | null,
): "accepted" | "pending-rebind" | "unknown" {
  if (accepted === null) return "unknown";
  return accepted === declared ? "accepted" : "pending-rebind";
}

function buildEnvironmentReadiness(
  env: (typeof CATALOG_CORE.environments)[number],
  ctx: EnvironmentBuildContext,
): DeliveryEnvironmentReadiness {
  const argoApp = argoAppForEnvironment(env.id);
  const argo = argoApp === undefined ? undefined : ctx.argoByApp.get(argoApp);
  const envSignals = ctx.detail.signals.filter(
    (signal) =>
      signal.attributes["environment"] === env.id ||
      signal.attributes["environmentId"] === env.id ||
      signal.detail?.includes(env.id) === true ||
      signal.title.includes(env.id),
  );

  const acceptedRecipeFromSignal = envSignals
    .map((signal) =>
      readStringAttr(signal.attributes, [
        "acceptedRecipeRevisionId",
        "acceptedRecipe",
      ]),
    )
    .find((val) => val !== null);
  const acceptedConfigFromSignal = envSignals
    .map((signal) =>
      readStringAttr(signal.attributes, [
        "acceptedConfigurationRevisionId",
        "acceptedConfiguration",
      ]),
    )
    .find((val) => val !== null);

  const isHealthyArgo =
    argo?.syncStatus === "Synced" && argo.healthStatus === "Healthy";

  const acceptedRecipeRevisionId =
    acceptedRecipeFromSignal ?? (isHealthyArgo ? env.recipeRevisionId : null);
  const acceptedConfigurationRevisionId =
    acceptedConfigFromSignal ??
    (isHealthyArgo ? env.configurationRevisionId : null);

  const envApprovals = ctx.approvalSignals
    .filter(
      (signal) =>
        signal.attributes["environment"] === env.id ||
        signal.title.includes(env.id) ||
        signal.detail?.includes(env.id) === true ||
        ctx.envCount === 1,
    )
    .map((signal) => signal.title);

  const inboundEdges = CATALOG_CORE.edges
    .filter((edge) => edge.dependent === env.id)
    .map((edge) => {
      const upstreamApps = argoAppsForEnvironment(edge.prerequisite);
      const blocked = upstreamApps.some((app) => ctx.degradedApps.has(app));
      return {
        prerequisite: edge.prerequisite,
        rule: edge.rule,
        blocked,
      };
    });

  return {
    id: env.id,
    argoApp,
    automatic: env.automatic,
    approvalPolicy: env.approvalPolicy,
    declaredRecipeRevisionId: env.recipeRevisionId,
    declaredConfigurationRevisionId: env.configurationRevisionId,
    acceptedRecipeRevisionId,
    acceptedConfigurationRevisionId,
    recipeStatus: revisionStatus(
      env.recipeRevisionId,
      acceptedRecipeRevisionId,
    ),
    configStatus: revisionStatus(
      env.configurationRevisionId,
      acceptedConfigurationRevisionId,
    ),
    argoSyncStatus: argo?.syncStatus ?? null,
    argoHealthStatus: argo?.healthStatus ?? null,
    pendingApprovals: envApprovals,
    inboundEdges,
  };
}

/**
 * Computes Delivery declared vs accepted recipe/config revisions, pending
 * approvals, and prerequisite edge status for a service from `CATALOG_CORE`,
 * current Hub signals, and the Cluster ArgoCD facet.
 */
export function computeServiceDeliveryReadiness(
  serviceId: string,
  detail: ServiceDetail,
  cluster: ClusterFacet | null,
): ServiceDeliveryReadiness {
  const memberServices = CATALOG_CORE.services.filter(
    (svc) => svc.group === serviceId || svc.id === serviceId,
  );
  const memberIds = new Set(memberServices.map((svc) => svc.id));
  const envs = CATALOG_CORE.environments.filter((env) => {
    const owner = env.id.split("/")[0];
    return owner !== undefined && memberIds.has(owner);
  });

  const isPreparedInactive =
    envs.length === 0 &&
    memberServices.some((svc) =>
      Object.values(svc.legacy?.rootReleaseExclusions ?? {}).includes(
        "inactive",
      ),
    );

  const argoByApp = new Map(
    (cluster?.argoApps ?? []).map((app) => [app.name, app]),
  );
  const approvalSignals = detail.signals.filter(
    (signal) =>
      signal.kind.includes("approval") ||
      signal.title.toLowerCase().includes("approval"),
  );
  const degradedApps = new Set(
    (cluster?.argoApps ?? [])
      .filter(
        (app) => app.healthStatus !== "Healthy" || app.syncStatus !== "Synced",
      )
      .map((app) => app.name),
  );

  const ctx: EnvironmentBuildContext = {
    detail,
    argoByApp,
    degradedApps,
    approvalSignals,
    envCount: envs.length,
  };
  const environments = envs.map((env) => buildEnvironmentReadiness(env, ctx));

  return {
    serviceId,
    isPreparedInactive,
    environments,
    pendingApprovalsTotal: environments.reduce(
      (sum, env) => sum + env.pendingApprovals.length,
      0,
    ),
    blockedEdgesTotal: environments.reduce(
      (sum, env) =>
        sum + env.inboundEdges.filter((edge) => edge.blocked).length,
      0,
    ),
  };
}

function revisionSeverity(
  status: DeliveryEnvironmentReadiness["recipeStatus"],
): "ok" | "warning" | "unknown" {
  if (status === "accepted") return "ok";
  if (status === "pending-rebind") return "warning";
  return "unknown";
}

function DeliveryEnvironmentCard({
  env,
}: {
  readonly env: DeliveryEnvironmentReadiness;
}): React.JSX.Element {
  return (
    <div className="delivery-readiness-env-card">
      <div className="delivery-readiness-env-head">
        <strong className="ui-mono">{env.id}</strong>
        <div className="service-scaffold-chips">
          <Chip>{env.automatic ? "Automatic" : "Manual promotion"}</Chip>
          {env.approvalPolicy === "required" ? (
            <Chip>Approval required</Chip>
          ) : null}
          {env.argoHealthStatus === null ? null : (
            <Chip>
              {`${env.argoSyncStatus ?? "Unknown"} · ${env.argoHealthStatus}`}
            </Chip>
          )}
        </div>
      </div>

      <DescriptionList
        items={[
          {
            label: "Declared recipe",
            value: env.declaredRecipeRevisionId,
            mono: true,
          },
          {
            label: "Accepted recipe",
            value: (
              <>
                <StatusGlyph severity={revisionSeverity(env.recipeStatus)} />{" "}
                {env.acceptedRecipeRevisionId ?? "Awaiting observation"}
              </>
            ),
            mono: true,
            severity: revisionSeverity(env.recipeStatus),
          },
          {
            label: "Declared config",
            value: env.declaredConfigurationRevisionId,
            mono: true,
          },
          {
            label: "Accepted config",
            value: (
              <>
                <StatusGlyph severity={revisionSeverity(env.configStatus)} />{" "}
                {env.acceptedConfigurationRevisionId ?? "Awaiting observation"}
              </>
            ),
            mono: true,
            severity: revisionSeverity(env.configStatus),
          },
          {
            label: "Pending approvals",
            value:
              env.pendingApprovals.length === 0
                ? "None"
                : env.pendingApprovals.join("; "),
            severity: env.pendingApprovals.length > 0 ? "warning" : "ok",
          },
        ]}
      />

      {env.inboundEdges.length === 0 ? null : (
        <ul
          className="delivery-readiness-edges"
          aria-label={`Prerequisite edges for ${env.id}`}
        >
          {env.inboundEdges.map((edge) => (
            <li
              key={`${edge.prerequisite}-${edge.rule}`}
              className="delivery-readiness-edge"
            >
              <StatusGlyph
                severity={edge.blocked ? "error" : "ok"}
                label={edge.blocked ? "Blocked" : "Ready"}
              />
              <span className="ui-mono">{edge.prerequisite}</span>
              <span>→</span>
              <span className="ui-mono">{env.id}</span>
              <Chip>{edge.rule}</Chip>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DeliveryReadinessBody({
  serviceId,
  readiness,
}: {
  readonly serviceId: string;
  readonly readiness: ServiceDeliveryReadiness;
}): React.JSX.Element {
  if (readiness.isPreparedInactive) {
    return (
      <Banner
        severity="info"
        label="Prepared (inactive)"
        actions={
          <CopyButton
            text={`toolkit service activate ${serviceId}`}
            label="Copy activate command"
            variant="text"
          />
        }
      >
        This service is prepared behind its activation gate and has no active
        Delivery environment yet. After its first image publishes on{" "}
        <code>main</code>, run{" "}
        <code>{`toolkit service activate ${serviceId}`}</code>.
      </Banner>
    );
  }

  if (readiness.environments.length === 0) {
    return (
      <State kind="empty">
        No Delivery environments declared in catalog-document.json for{" "}
        <code>{serviceId}</code>.
      </State>
    );
  }

  return (
    <div className="delivery-readiness-envs">
      {readiness.pendingApprovalsTotal > 0 ? (
        <Banner severity="warning" label="Pending approval">
          {`${String(readiness.pendingApprovalsTotal)} release approval${readiness.pendingApprovalsTotal === 1 ? "" : "s"} awaiting operator confirmation in Delivery.`}
        </Banner>
      ) : null}
      {readiness.blockedEdgesTotal > 0 ? (
        <Banner severity="error" label="Blocked prerequisite">
          {`${String(readiness.blockedEdgesTotal)} prerequisite environment edge${readiness.blockedEdgesTotal === 1 ? " is" : "s are"} currently degraded or out of sync.`}
        </Banner>
      ) : null}
      {readiness.environments.map((env) => (
        <DeliveryEnvironmentCard key={env.id} env={env} />
      ))}
    </div>
  );
}

export function DeliveryReadinessPanel({
  detail,
}: {
  readonly detail: ServiceDetail;
}): React.JSX.Element {
  const clusterState = useOptionalFacet("cluster");
  const cluster = Loaded.getOrElse(clusterState, null);
  const readiness = useMemo(
    () => computeServiceDeliveryReadiness(detail.service.id, detail, cluster),
    [cluster, detail],
  );

  const deliveryServiceUrl = `${APP_HOSTS.delivery}/pipelines/${encodeURIComponent(detail.service.id)}`;

  return (
    <Section
      title="Delivery readiness"
      actions={
        <ButtonLink
          href={deliveryServiceUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open in Delivery
          <ExternalLinkIcon aria-hidden="true" />
        </ButtonLink>
      }
    >
      <DeliveryReadinessBody
        serviceId={detail.service.id}
        readiness={readiness}
      />
    </Section>
  );
}
