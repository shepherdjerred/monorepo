import { SecurityPages } from "@shepherdjerred/security/hub-client";
import {
  securityFindingsSearch,
  securityLearningsSearch,
  securitySurfaceSearch,
} from "@shepherdjerred/security/hub-search";
import {
  createRoute,
  useParams,
  type AnyRootRoute,
} from "@tanstack/react-router";
import type { ComponentType } from "react";
import { z } from "zod";

const SecurityProjectParams = z.object({ project: z.string() });
const SecurityFindingRefParams = z.object({ ref: z.string() });
const SecurityFindingParams = z.object({
  project: z.string(),
  ref: z.string(),
});

function useSecurityParams<T>(schema: z.ZodType<T>): T {
  const params: unknown = useParams({ strict: false });
  return schema.parse(params);
}

function securityPage(page: ComponentType): () => React.JSX.Element {
  const PageComponent = page;
  return function SecurityRoutePage() {
    return <PageComponent />;
  };
}

function SecurityProjectSurfaceRoute(): React.JSX.Element {
  const { project } = useSecurityParams(SecurityProjectParams);
  return <SecurityPages.ProjectSurfacePage projectSlug={project} />;
}

function triagePage(tab: "overview" | "decisions") {
  return function SecurityTriageRoute() {
    const { project } = useSecurityParams(SecurityProjectParams);
    return <SecurityPages.ProjectTriagePage projectSlug={project} tab={tab} />;
  };
}

function SecurityProjectFindingsRoute(): React.JSX.Element {
  const { project } = useSecurityParams(SecurityProjectParams);
  return <SecurityPages.ProjectFindingsPage projectSlug={project} />;
}

function SecurityFindingDetailRoute(): React.JSX.Element {
  const { project, ref } = useSecurityParams(SecurityFindingParams);
  return (
    <SecurityPages.FindingDetailPage projectSlug={project} findingRef={ref} />
  );
}

function SecurityFindingRefRoute(): React.JSX.Element {
  const { ref } = useSecurityParams(SecurityFindingRefParams);
  return <SecurityPages.FindingRefPage findingRef={ref} />;
}

function SecurityProjectScansRoute(): React.JSX.Element {
  const { project } = useSecurityParams(SecurityProjectParams);
  return <SecurityPages.ProjectScansPage projectSlug={project} />;
}

function SecurityProjectLearningsRoute(): React.JSX.Element {
  const { project } = useSecurityParams(SecurityProjectParams);
  return <SecurityPages.ProjectLearningsPage projectSlug={project} />;
}

function SecurityProjectSettingsRoute(): React.JSX.Element {
  const { project } = useSecurityParams(SecurityProjectParams);
  return <SecurityPages.ProjectSettingsPage projectSlug={project} />;
}

/**
 * Security module routes served under `/security` from `@shepherdjerred/security`.
 */
export function createSecurityRoutes<TRoot extends AnyRootRoute>(
  getParentRoute: () => TRoot,
) {
  return [
    createRoute({
      getParentRoute,
      path: "/security",
      validateSearch: securitySurfaceSearch,
      component: securityPage(SecurityPages.SecurityIndexPage),
    }),
    createRoute({
      getParentRoute,
      path: "/security/findings",
      validateSearch: securityFindingsSearch,
      component: securityPage(SecurityPages.AllFindingsPage),
    }),
    createRoute({
      getParentRoute,
      path: "/security/findings/$ref",
      component: SecurityFindingRefRoute,
    }),
    createRoute({
      getParentRoute,
      path: "/security/$project",
      validateSearch: securitySurfaceSearch,
      component: SecurityProjectSurfaceRoute,
    }),
    createRoute({
      getParentRoute,
      path: "/security/$project/overview",
      component: triagePage("overview"),
    }),
    createRoute({
      getParentRoute,
      path: "/security/$project/decisions",
      component: triagePage("decisions"),
    }),
    createRoute({
      getParentRoute,
      path: "/security/$project/findings",
      validateSearch: securityFindingsSearch,
      component: SecurityProjectFindingsRoute,
    }),
    createRoute({
      getParentRoute,
      path: "/security/$project/findings/$ref",
      component: SecurityFindingDetailRoute,
    }),
    createRoute({
      getParentRoute,
      path: "/security/$project/scans",
      component: SecurityProjectScansRoute,
    }),
    createRoute({
      getParentRoute,
      path: "/security/$project/learnings",
      validateSearch: securityLearningsSearch,
      component: SecurityProjectLearningsRoute,
    }),
    createRoute({
      getParentRoute,
      path: "/security/$project/settings",
      component: SecurityProjectSettingsRoute,
    }),
  ] as const;
}
