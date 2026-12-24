import {
  fetchHubFederatedSearch,
  type HubFederatedSearchItem,
} from "@shepherdjerred/console-client";
import {
  Button,
  ButtonLink,
  Section,
  State,
  buildCrossOriginHref,
} from "@shepherdjerred/console-ui";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon, PlusIcon } from "lucide-react";

import { openQuickCreateIssue } from "#modules/tracker/store.ts";
import type { ServiceDetail } from "#shared/ops-schema";
import { facetQuery } from "#client/ops/ops-api.ts";
import { SignalList } from "#client/ops/signal-list.tsx";

export function ServiceReleasesTab({
  detail,
}: {
  readonly detail: ServiceDetail;
}): React.JSX.Element {
  const { service } = detail;
  const deliverySignals = detail.signals.filter(
    (signal) => signal.source === "argocd" || signal.source === "ci",
  );
  const flagsFacet = useQuery(facetQuery("flags"));
  const matchingFlags = (flagsFacet.data?.data?.flags ?? []).filter(
    (flag) =>
      flag.key.toLowerCase().includes(service.id.toLowerCase()) ||
      service.namespaces.some((ns) =>
        flag.namespace.toLowerCase().includes(ns.toLowerCase()),
      ),
  );
  const deliveryHref = buildCrossOriginHref({
    targetHost: APP_HOSTS.delivery,
    path: `/pipelines/${encodeURIComponent(service.id)}`,
    fromAppId: "hub",
    returnTo: `/services/${encodeURIComponent(service.id)}`,
  });
  const flagsHref = buildCrossOriginHref({
    targetHost: APP_HOSTS.flags,
    path: "/",
    fromAppId: "hub",
    returnTo: `/services/${encodeURIComponent(service.id)}`,
  });

  return (
    <div className="stack">
      <Section title="Delivery & deploy variants">
        <div className="trk-toolbar">
          <span className="inv-range-note">
            {service.deploy.length} configured deploy variant
            {service.deploy.length === 1 ? "" : "s"} · {service.argoApps.length}{" "}
            Argo CD application{service.argoApps.length === 1 ? "" : "s"}
          </span>
          <ButtonLink href={deliveryHref}>
            Open in Delivery
            <ExternalLinkIcon aria-hidden="true" />
          </ButtonLink>
        </div>
        {service.deploy.length === 0 ? (
          <State kind="empty">
            No Delivery pipeline variants declared for {service.id}.
          </State>
        ) : (
          <div className="ui-table-scroll">
            <table className="ui-table" aria-label="Deploy variants">
              <thead>
                <tr>
                  <th scope="col">Variant</th>
                  <th scope="col">Argo CD apps</th>
                  <th scope="col">Namespaces</th>
                </tr>
              </thead>
              <tbody>
                {service.deploy.map((variant) => (
                  <tr key={variant.name}>
                    <th scope="row" className="mono">
                      {variant.name}
                    </th>
                    <td className="mono">
                      {service.argoApps.length === 0
                        ? "—"
                        : service.argoApps.join(", ")}
                    </td>
                    <td className="mono">
                      {service.namespaces.length === 0
                        ? "—"
                        : service.namespaces.join(", ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Pending approvals & delivery signals">
        <SignalList
          signals={deliverySignals}
          empty="No active Delivery or Argo CD signals for this service."
          label="Delivery signals"
          showService={false}
        />
      </Section>

      <Section title="Feature flags">
        <div className="trk-toolbar">
          <span className="inv-range-note">
            {matchingFlags.length} matching managed flag
            {matchingFlags.length === 1 ? "" : "s"}
          </span>
          <ButtonLink href={flagsHref}>
            Open in Flags
            <ExternalLinkIcon aria-hidden="true" />
          </ButtonLink>
        </div>
        {matchingFlags.length === 0 ? (
          <State kind="empty">
            No feature flags scoped specifically to {service.id}.
          </State>
        ) : (
          <div className="ui-table-scroll">
            <table className="ui-table" aria-label="Service feature flags">
              <thead>
                <tr>
                  <th scope="col">Namespace</th>
                  <th scope="col">Flag</th>
                  <th scope="col">State</th>
                </tr>
              </thead>
              <tbody>
                {matchingFlags.map((flag) => (
                  <tr key={`${flag.namespace}:${flag.key}`}>
                    <td className="mono">{flag.namespace}</td>
                    <th scope="row" className="mono">
                      {flag.key}
                    </th>
                    <td>
                      {flag.prodEnabled
                        ? "Prod ON"
                        : flag.betaEnabled
                          ? "Beta ON"
                          : "Off"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}

function CrossOriginResultList({
  items,
  targetHost,
  serviceId,
  ariaLabel,
}: {
  readonly items: readonly HubFederatedSearchItem[];
  readonly targetHost: string;
  readonly serviceId: string;
  readonly ariaLabel: string;
}): React.JSX.Element {
  return (
    <ul className="trk-list" aria-label={ariaLabel}>
      {items.map((item) => (
        <li key={item.id} className="trk-row">
          <div className="trk-row-main">
            <a
              className="trk-id-link"
              href={buildCrossOriginHref({
                targetHost,
                path: new URL(item.href).pathname,
                fromAppId: "hub",
                returnTo: `/services/${encodeURIComponent(serviceId)}`,
              })}
            >
              {item.label}
            </a>
            {item.detail === undefined ? null : (
              <span className="trk-meta">{item.detail}</span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ServiceErrorsAndIssuesTab({
  detail,
}: {
  readonly detail: ServiceDetail;
}): React.JSX.Element {
  const { service } = detail;
  const hubOrigin =
    "location" in globalThis ? globalThis.location.origin : APP_HOSTS.hub;

  const errorsSearch = useQuery({
    queryKey: ["service-errors-search", service.id],
    retry: false,
    queryFn: ({ signal }) =>
      fetchHubFederatedSearch(service.id, {
        hubOrigin,
        scope: "errors",
        signal,
      }),
  });

  const trackerSearch = useQuery({
    queryKey: ["service-tracker-search", service.id],
    retry: false,
    queryFn: ({ signal }) =>
      fetchHubFederatedSearch(service.id, {
        hubOrigin,
        scope: "tracker",
        signal,
      }),
  });

  const errorsHref = buildCrossOriginHref({
    targetHost: APP_HOSTS.errors,
    path: "/",
    fromAppId: "hub",
    returnTo: `/services/${encodeURIComponent(service.id)}`,
  });

  const trackerHref = buildCrossOriginHref({
    targetHost: APP_HOSTS.tracker,
    path: "/",
    fromAppId: "hub",
    returnTo: `/services/${encodeURIComponent(service.id)}`,
  });

  const errorItems = errorsSearch.data?.results ?? [];
  const trackerItems = trackerSearch.data?.results ?? [];

  return (
    <div className="stack">
      <Section title="Errors">
        <div className="trk-toolbar">
          <span className="inv-range-note">
            Projects:{" "}
            {service.bugsinkProjects.length === 0
              ? "none registered"
              : service.bugsinkProjects.join(", ")}
          </span>
          <ButtonLink href={errorsHref}>
            Open in Errors
            <ExternalLinkIcon aria-hidden="true" />
          </ButtonLink>
        </div>
        {errorsSearch.isPending ? (
          <State kind="loading">Loading Errors issues…</State>
        ) : errorsSearch.isError ? (
          <State kind="error">Live Errors search is unavailable.</State>
        ) : errorItems.length === 0 ? (
          <State kind="empty">
            No matching Error issues for {service.title}.
          </State>
        ) : (
          <CrossOriginResultList
            items={errorItems}
            targetHost={APP_HOSTS.errors}
            serviceId={service.id}
            ariaLabel="Service error issues"
          />
        )}
      </Section>

      <Section title="Related Tracker issues">
        <div className="trk-toolbar">
          <span className="inv-range-note">
            {trackerItems.length} related Tracker or Forum item
            {trackerItems.length === 1 ? "" : "s"}
          </span>
          <div className="trk-toolbar-actions">
            <Button
              variant="primary"
              onClick={() => {
                openQuickCreateIssue({
                  teamKey: "AI",
                  title: `[${service.title}] `,
                  description: `Service: \`${service.id}\`\nHub link: ${APP_HOSTS.hub}/services/${service.id}\n`,
                  contextLabel: `Service ${service.title}`,
                });
              }}
            >
              <PlusIcon aria-hidden="true" />
              Create linked issue
            </Button>
            <ButtonLink href={trackerHref}>
              Open in Tracker
              <ExternalLinkIcon aria-hidden="true" />
            </ButtonLink>
          </div>
        </div>
        {trackerSearch.isPending ? (
          <State kind="loading">Loading related Tracker issues…</State>
        ) : trackerSearch.isError ? (
          <State kind="error">Live Tracker search is unavailable.</State>
        ) : trackerItems.length === 0 ? (
          <State kind="empty">
            No Tracker issues or forum threads match {service.id}.
          </State>
        ) : (
          <CrossOriginResultList
            items={trackerItems}
            targetHost={APP_HOSTS.tracker}
            serviceId={service.id}
            ariaLabel="Related Tracker issues"
          />
        )}
      </Section>
    </div>
  );
}
