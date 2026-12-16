import type { FetchTransport } from "#integrations/http.ts";

/** Only the qBittorrent wire is synthetic. Ownership is whatever the real
 * submission writes, and the inventory contains both overlapping hashes. */
export function transferWire(size: number) {
  const control = {
    progress: 0.74856,
    connected: true,
    state: "stalledDL",
    peer: "",
  };
  const transfers = new Map<string, URLSearchParams>();
  const inventory = () =>
    [...transfers].map(([hash, form]) => ({
      hash,
      infohash_v1: hash,
      infohash_v2: "",
      name: "fixture",
      tags: form.get("tags"),
      category: form.get("category"),
      save_path: form.get("savepath"),
      content_path: `${String(form.get("savepath"))}/fixture.mkv`,
      state: control.state,
      progress: control.progress,
      size,
      force_start: false,
      auto_tmm: form.get("autoTMM") === "true",
      ratio: 0,
      seeding_time: 0,
      share_limit_action: form.get("shareLimitAction"),
      max_ratio: -1,
      max_seeding_time: -1,
      max_inactive_seeding_time: -1,
      ratio_limit: Number(form.get("ratioLimit")),
      seeding_time_limit: Number(form.get("seedingTimeLimit")),
      inactive_seeding_time_limit: Number(form.get("inactiveSeedingTimeLimit")),
    }));
  const respond = (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/auth/login"))
      return new Response("Ok.", { headers: { "Set-Cookie": "SID=fixture" } });
    if (url.pathname.endsWith("/transfer/info"))
      return Response.json({
        connection_status: control.connected ? "connected" : "disconnected",
      });
    if (url.pathname.endsWith("/torrents/files")) return Response.json([]);
    if (url.pathname.endsWith("/torrents/info")) {
      const rows = inventory();
      const first = rows[0];
      if (first !== undefined && control.peer !== "") {
        const hash = "f".repeat(40);
        rows.push({
          ...first,
          hash,
          infohash_v1: hash,
          state: control.peer,
          progress: 1,
        });
      }
      return Response.json(rows);
    }
    if (
      !url.pathname.endsWith("/torrents/add") ||
      !(init.body instanceof URLSearchParams)
    )
      throw new Error("Unexpected transfer operation");
    const hash = new URL(init.body.get("urls") ?? "").searchParams
      .get("xt")
      ?.replace("urn:btih:", "");
    if (hash === undefined || transfers.has(hash))
      throw new Error("Missing or duplicate transfer");
    transfers.set(hash, init.body);
    return Response.json({
      success_count: 1,
      added_torrent_ids: [hash],
      failure_count: 0,
      pending_count: 0,
    });
  };
  const transport: FetchTransport = (url, init) =>
    Promise.resolve(respond(url, init));
  return { transport, control, hashes: () => [...transfers.keys()] };
}
