import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";

/** This handler is mounted only on the dedicated authenticated TLS listener. */
export function imageRefreshAuthorizationHandler(
  authorize:
    | ((intentId: string, token: string) => Promise<unknown>)
    | undefined,
) {
  return async (request: Request): Promise<Response> => {
    const token = request.headers.get("authorization");
    if (token === null || !token.startsWith("Bearer ") || token.length <= 7)
      return new Response(null, { status: 401 });
    if (authorize === undefined) return new Response(null, { status: 503 });
    const match =
      /^\/api\/v1\/image-refresh\/intents\/([^/]+)\/authorized-job$/u.exec(
        new URL(request.url).pathname,
      );
    const id = z.uuid().safeParse(match?.[1]);
    if (!id.success) return new Response(null, { status: 404 });
    try {
      return Response.json(await authorize(id.data, token.slice(7)));
    } catch (error) {
      const refused =
        error instanceof DeliveryError &&
        [
          "FORBIDDEN",
          "UNAUTHORIZED",
          "INVALID",
          "NOT_FOUND",
          "SOURCE_SUPERSEDED",
        ].includes(error.code);
      return new Response(null, { status: refused ? 403 : 503 });
    }
  };
}
