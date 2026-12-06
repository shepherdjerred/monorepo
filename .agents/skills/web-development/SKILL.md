---
name: web-development
description: Develop or change first-party web frontends in this monorepo, including React applications, Astro sites, and interactive islands. Use before frontend implementation or migration.
---

# Web development

Read the [web stack reference](../../../packages/docs/wiki/src/content/docs/reference/web-stack.md) before choosing frontend libraries or changing async data flows. The reference defines required, preferred, and conditional choices; the [console stack](../../../packages/docs/wiki/src/content/docs/reference/console-stack.md) adds the rules specific to ops consoles.

Use `modern-web-guidance` for applicable HTML, CSS, accessibility, and client-side platform work. Load the relevant product skill as well. Preserve the project's design language and verify browser-visible changes in a rendered browser at appropriate viewport sizes.

Use TanStack Query and `@shepherdjerred/loaded` for async data consumption. Render loading and error states through `LoadingBlock` when a rendering boundary is needed. Do not introduce React Suspense, `React.lazy`, or suspense query hooks. For protocols and operations that cannot use the standard, establish the actual constraint and document the narrow exception.

Keep a successful response renderable through an ordinary refresh failure, with a visible stale notice. Treat authoritative access loss and resource absence as cached outcomes. Scope protected queries to the identity and resource, and retire pending requests and data from a previous scope. Keep optional sections independent of each other.

Use Query to load expensive browser chunks and retain `networkMode: "always"` when an offline service worker can supply them. Keep durable synchronization and continuous subscriptions in their owning engines. Use the web stack reference to identify the exception and cover its lifecycle in verification.

Prefer Vitest browser mode for browser component and integration tests, including accessibility checks. Retain Playwright for full-application flows and follow the repository's affected E2E requirements. Run the focused checks required by repository and package guidance.

Before committing static site or frontend changes, run the single-boot local quality battery `toolkit audit <pkg>` (e.g. `toolkit audit sjer-red`, `toolkit audit glitter-boys`, `toolkit audit ts-mc-docs`) to verify axe-core WCAG 2.2 AA accessibility, Lighthouse Performance/SEO/Best Practices, technical SEO/AI-readiness/internal links, and built-artifact site health in one pass.
