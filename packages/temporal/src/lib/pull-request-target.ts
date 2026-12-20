import { z } from "zod";

const repository = z.object({ id: z.number().int().positive() });
const stackedPull = z.object({
  base: z.object({ repo: repository }),
  head: z.object({ repo: repository }),
  stack: z.object({
    number: z.number().int().positive(),
    base: z.object({
      ref: z.literal("main"),
      sha: z.string().regex(/^[0-9a-f]{40}$/u),
    }),
    position: z.number().int().min(2),
    size: z.number().int().positive().max(15),
  }),
});

/** Only use for GitHub API responses and verified webhook payloads. A branch
 * name alone can never promote a child PR into the protected review path. */
export function pullRequestTarget(pr: { base: { ref: string } }): string {
  if (pr.base.ref === "main") return "main";
  const result = stackedPull.safeParse(pr);
  if (!result.success) return pr.base.ref;
  const { base, head, stack } = result.data;
  return head.repo.id === base.repo.id && stack.position <= stack.size
    ? stack.base.ref
    : pr.base.ref;
}
