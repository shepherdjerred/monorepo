/**
 * Exact PyPI packages the host metrics collectors install when their
 * container starts. PyPI keeps every release, so an exact `==` pin cannot
 * disappear the way an Alpine package build can.
 *
 * The collectors' `apk add` lines are deliberately not pinned here: Alpine
 * keeps only the newest build of a package per release, so an exact apk pin
 * would crash-loop the privileged pod once Alpine ships the next build. The
 * durable fix is a baked collector image (AI-1725); until then the images are
 * pinned by digest and the apk installs are tracked in
 * `collector-packages.test.ts`.
 */

/** PyPI release 0.26.0 was published 2026-07-24. */
export const COLLECTOR_PIP_PACKAGES = {
  prometheusClient: "prometheus_client==0.26.0",
} as const;
