import { register } from "@shepherdjerred/streambot/observability/metrics-registry.ts";

let activeRooms: (() => number) | undefined;

/**
 * Names what `GET /busy` counts: voice rooms with playback under way. The
 * session manager is built after the metrics server starts, so `/busy`
 * answers 503 until this is set.
 */
export function setActiveRoomSource(source: () => number): void {
  activeRooms = source;
}

/**
 * `GET /busy` for Delivery's `stream-idle` gate: `{ active }` is the number of
 * voice rooms with playback under way, between tracks included.
 */
export function busyResponse(): Response {
  return activeRooms === undefined
    ? new Response("sessions not started\n", { status: 503 })
    : Response.json({ active: activeRooms() });
}

/** The metrics listener's routes: `/metrics`, `/busy` and `/healthz`. */
export async function handleMetricsRequest(req: Request): Promise<Response> {
  const { pathname } = new URL(req.url);
  if (pathname === "/metrics") {
    return new Response(await register.metrics(), {
      status: 200,
      headers: { "content-type": register.contentType },
    });
  }
  if (pathname === "/busy") return busyResponse();
  return pathname === "/healthz"
    ? new Response("ok\n", { status: 200 })
    : new Response("not found\n", { status: 404 });
}
