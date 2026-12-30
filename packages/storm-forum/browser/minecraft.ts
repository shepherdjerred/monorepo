// Browser refreshes only the public cache; it never probes or wakes Minecraft.
import { z } from "zod";

const ReplySchema = z.object({
  html: z.string(),
  status: z.object({ checkedAt: z.number().nullable() }),
});
const card = document.querySelector<HTMLElement>("[data-storm-minecraft]");
if (card) {
  const endpoint = card.dataset["stormMinecraft"];
  const live = card.querySelector<HTMLElement>("[data-storm-minecraft-live]");
  if (endpoint === undefined || endpoint === "" || !live)
    throw new Error("Minecraft card is missing its refresh contract");
  const statusEndpoint = new URL(endpoint, location.href).href;
  let checkedAt = Number(card.dataset["checkedAt"]);
  const staleAfter = Number(card.dataset["staleAfter"]);
  let pending = false;
  let lastHtml = "";
  let expirationTimer: number | undefined;
  function expire() {
    if (checkedAt > 0 && Date.now() < (checkedAt + staleAfter) * 1000) return;
    lastHtml = "";
    const badge = live?.querySelector<HTMLElement>("[data-minecraft-state]");
    if (badge) {
      badge.textContent = "Unavailable";
      badge.classList.remove("stormJoinBadge--online");
    }
    for (const value of live?.querySelectorAll<HTMLElement>(
      "[data-minecraft-java-version], [data-minecraft-bedrock-version]",
    ) ?? [])
      value.textContent = "—";
    for (const value of live?.querySelectorAll<HTMLElement>(
      "[data-minecraft-players], [data-minecraft-games]",
    ) ?? [])
      value.replaceChildren();
  }
  live.addEventListener(
    "error",
    (event) => {
      if (event.target instanceof HTMLImageElement)
        event.target.parentElement?.classList.add("stormJoinPlayer--error");
    },
    true,
  );
  function scheduleExpiration() {
    clearTimeout(expirationTimer);
    const remaining = (checkedAt + staleAfter) * 1000 - Date.now();
    if (checkedAt <= 0 || remaining <= 0) expire();
    else expirationTimer = setTimeout(expire, remaining);
  }
  async function refresh() {
    if (pending || document.hidden) return;
    pending = true;
    try {
      const response = await fetch(statusEndpoint, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok)
        throw new Error(
          `Minecraft cache returned HTTP ${String(response.status)}`,
        );
      const result = ReplySchema.parse(await response.json());
      // The same-origin XenForo template escapes every value; no remote game HTML is accepted.
      if (live && result.html !== lastHtml) {
        const parsed = new DOMParser().parseFromString(
          result.html,
          "text/html",
        );
        live.replaceChildren(
          ...[...parsed.body.childNodes].map((node) =>
            document.importNode(node, true),
          ),
        );
        lastHtml = result.html;
      }
      checkedAt = result.status.checkedAt ?? 0;
    } catch (error) {
      console.warn(
        "Minecraft card refresh failed",
        error instanceof Error ? error.message : "Unknown error",
      );
    } finally {
      pending = false;
      scheduleExpiration();
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      expire();
      void refresh();
    }
  });
  setInterval(() => {
    void refresh();
  }, 60_000);
  scheduleExpiration();
  void refresh();
}
