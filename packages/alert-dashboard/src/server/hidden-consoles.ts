import { reportRepeatingFailure } from "@shepherdjerred/bugsink-config/server";
import { OperatorConsoleIdSchema } from "@shepherdjerred/ops-model/surfaces/platform-surfaces-schema.ts";
import { z } from "zod";

const HiddenConsolesSchema = z.array(OperatorConsoleIdSchema);

/** A broken answer hides nothing; the status dots do not depend on it. */
export async function readHiddenConsoles(
  load: (() => Promise<readonly string[]>) | undefined,
): Promise<readonly string[] | undefined> {
  if (load === undefined) return [];
  try {
    return HiddenConsolesSchema.parse(await load());
  } catch (error) {
    reportRepeatingFailure("rail_status_hidden_consoles_failed", error, {
      operation: "hidden-consoles",
    });
    return undefined;
  }
}
