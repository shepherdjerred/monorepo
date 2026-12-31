import { TRPCError } from "@trpc/server";
import { z } from "zod";

/**
 * Why an ordinary signed-in person was turned away, for the app to say
 * something useful about. The error formatter turns it into
 * `error.data.accessRefusal`.
 *
 * - `no_shared_server`: they share no server with Scout.
 * - `feature_disabled`: they do, and it is switched off in all of them.
 * - `servers_unavailable`: Scout could not find out. Trying again may work.
 */
export const AccessRefusalCauseSchema = z.object({
  accessRefusal: z.enum([
    "no_shared_server",
    "feature_disabled",
    "servers_unavailable",
  ]),
});
export type AccessRefusal = z.infer<
  typeof AccessRefusalCauseSchema
>["accessRefusal"];

export function accessRefused(
  accessRefusal: AccessRefusal,
  message: string,
): TRPCError {
  return new TRPCError({
    code:
      accessRefusal === "servers_unavailable"
        ? "SERVICE_UNAVAILABLE"
        : "FORBIDDEN",
    message,
    cause: { accessRefusal },
  });
}
