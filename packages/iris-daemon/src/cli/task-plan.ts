import {
  HostCliToolSchema,
  TaskRequestItemSchema,
  type TaskRequestItem,
} from "@shepherdjerred/iris-protocol/approvals";
import { z } from "zod";

const ReasonSchema = z.string().min(1).max(500).optional();

const PlanSchema = z.strictObject({
  title: z.string().min(1).max(200),
  items: z
    .array(
      z.union([
        z.strictObject({
          run: z.array(z.string()).min(2),
          reason: ReasonSchema,
        }),
        z.strictObject({ login: z.string().min(1), reason: ReasonSchema }),
        z.strictObject({
          card: z.string().min(1),
          address: z.boolean().default(false),
          reason: ReasonSchema,
        }),
        z.strictObject({ site: z.string().min(1), reason: ReasonSchema }),
        z.strictObject({ address: z.string().min(1), reason: ReasonSchema }),
      ]),
    )
    .min(1)
    .max(25),
});

function toSite(site: string): string {
  return site.includes("://") ? site : `https://${site}`;
}

function toFill(
  kind: "login" | "card" | "identity",
  site: string,
  reason: string | undefined,
  includeIdentity = false,
): TaskRequestItem {
  return TaskRequestItemSchema.parse({
    type: "fill",
    kind,
    site: toSite(site),
    includeIdentity,
    ...(reason === undefined ? {} : { reason }),
  });
}

/** Turns the JSON that Iris writes into what the broker checks. */
export function parseTaskPlan(text: string): {
  readonly title: string;
  readonly items: TaskRequestItem[];
} {
  const plan = PlanSchema.parse(JSON.parse(text));
  return {
    title: plan.title,
    items: plan.items.map((item) => {
      if ("login" in item) return toFill("login", item.login, item.reason);
      if ("site" in item) {
        return TaskRequestItemSchema.parse({
          type: "site",
          host: new URL(toSite(item.site)).hostname,
          ...(item.reason === undefined ? {} : { reason: item.reason }),
        });
      }
      if ("card" in item) {
        return toFill("card", item.card, item.reason, item.address);
      }
      if ("address" in item) {
        return toFill("identity", item.address, item.reason);
      }
      const [first = "", ...rest] = item.run;
      const argv = first === "toolkit" ? rest : item.run;
      const tool = HostCliToolSchema.safeParse(argv[0]);
      if (!tool.success) {
        throw new Error(
          `"${item.run.join(" ")}" can't be approved ahead of time. Run it on its own and it asks if it needs to.`,
        );
      }
      return {
        type: "command",
        tool: tool.data,
        args: argv.slice(1),
        ...(item.reason === undefined ? {} : { reason: item.reason }),
      };
    }),
  };
}
