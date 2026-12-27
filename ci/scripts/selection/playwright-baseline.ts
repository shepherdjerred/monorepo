import { ensureAncestor } from "../selectors/ensure-ancestor.ts";
import {
  PLAYWRIGHT_TARGETS,
  SITE_ARTIFACT_TARGETS,
  type PlaywrightSelection,
} from "./playwright-targets.ts";

/** Only advance the browser comparison strictly inside release..HEAD. */
export async function newerBrowserBase(
  release: string,
  env: Readonly<Record<string, string | undefined>>,
  execute: Parameters<typeof ensureAncestor>[2],
): Promise<string | null> {
  const candidate = env["CI_BROWSER_BASE"];
  if (
    candidate === undefined ||
    candidate === release ||
    !/^[a-f\d]{40}$/u.test(candidate) ||
    env["CI_PIPELINE_EVENT"] !== "push" ||
    (env["CI_REPO_DEFAULT_BRANCH"] ?? "") === "" ||
    env["CI_COMMIT_BRANCH"] !== env["CI_REPO_DEFAULT_BRANCH"]
  )
    return null;
  const head = await execute(["git", "rev-parse", "HEAD"]);
  if (
    head.exitCode !== 0 ||
    head.stdout.trim() !== env["CI_COMMIT_SHA"] ||
    candidate === head.stdout.trim()
  )
    return null;
  // Resolving the release ancestor already deepened this checkout.
  if (!(await ensureAncestor(candidate, "HEAD", execute, false))) return null;
  return (await ensureAncestor(release, candidate, execute, false))
    ? candidate
    : null;
}

/** Sites still consumes this push's own tested bundles for the release diff. */
export function withReleaseSites(
  browser: PlaywrightSelection,
  release: PlaywrightSelection,
): PlaywrightSelection {
  if (browser.mode === "all") return browser;
  const reasons = { ...browser.reasons };
  for (const target of release.targets) {
    if (SITE_ARTIFACT_TARGETS.has(target.package)) {
      reasons[target.package] ??= [
        "tested site bundle required by the release diff",
      ];
    }
  }
  return {
    ...browser,
    targets: PLAYWRIGHT_TARGETS.filter((target) =>
      Object.hasOwn(reasons, target.package),
    ),
    reasons,
  };
}
