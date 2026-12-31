import { z } from "zod";
import { EventContentSchema } from "@shepherdjerred/storm-stats/shared/next/events.ts";
import content from "./content.json";

/** The twelve yearly events, in the order of the year. */
export const EVENT_CONTENT = z.array(EventContentSchema).parse(content);
