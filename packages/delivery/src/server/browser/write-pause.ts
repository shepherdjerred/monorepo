/**
 * Writes that still run while Delivery's writes are paused: results of work
 * already admitted, recovery (I4), and definition registration (C3). Every
 * other write is refused `PAUSED`. Takes the REST path, so the tRPC twin of a
 * route is decided by the same rule.
 */
export function writableWhilePaused(path: string): boolean {
  return (
    /\/deployments\/[^/]+\/(?:cancel|finish|orphan|lease|handoff|successor|monitor\/observations|drift|attestations)$/.test(
      path,
    ) ||
    /^\/api\/v1\/dispatch\/[^/]+\/submitted$/.test(path) ||
    // Recovery opens, settles and closes while writes are paused (I4);
    // the ownership handover needs both paused writes and no pending one.
    /^\/api\/v1\/deployments\/[^/]+\/recovery-intents$/.test(path) ||
    /^\/api\/v1\/recovery-intents\/[^/]+\/(?:settle|abandon)$/.test(path) ||
    /\/worker-recovery(?:\/|$)/.test(path) ||
    /\/minecraft-recovery(?:\/|$)/.test(path) ||
    (/\/content-recovery(?:\/|$)/.test(path) &&
      !path.endsWith("/admit-repair")) ||
    (/\/platform-recovery(?:\/|$)/.test(path) &&
      !path.endsWith("/admit-apply")) ||
    /^\/api\/v1\/forum\/baselines\/[^/]+\/(?:submitted|complete|fail)$/.test(
      path,
    ) ||
    /^\/api\/v1\/platform\/plans$/.test(path) ||
    // Registering definitions has no effect on a running system (C3);
    // the cutover reconciles the catalog before writes resume.
    path === "/api/v1/catalog/reconcile" ||
    /^\/api\/v1\/environments\/[^/]+\/removed$/.test(path)
  );
}
