import type { z } from "zod";
import { BridgeRequestError } from "#bridge/client.ts";

/** A request the daemon rejects with a status and a message. */
export class DaemonError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export async function body<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
): Promise<z.infer<Schema>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new DaemonError("Request body must be JSON");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new DaemonError(`Invalid request: ${parsed.error.message}`);
  }
  return parsed.data;
}

/** Validates an outgoing body so the daemon never emits off-contract JSON. */
export function reply(schema: z.ZodType, value: unknown): Response {
  return Response.json(schema.parse(value));
}

export function bridgeErrorResponse(error: unknown): Response | null {
  if (!(error instanceof BridgeRequestError)) return null;
  const status = error.status >= 400 && error.status < 600 ? error.status : 502;
  return Response.json(
    { error: `bridge ${error.code}: ${error.message}` },
    { status },
  );
}
