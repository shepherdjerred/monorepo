import { expect } from "vitest";
import { z } from "zod";

const Policy = z.object({ spec: z.object({ egress: z.array(z.unknown()) }) });
const Rule = z.object({
  to: z.array(
    z.object({
      namespaceSelector: z
        .object({ matchLabels: z.record(z.string(), z.string()) })
        .optional(),
      podSelector: z
        .object({ matchLabels: z.record(z.string(), z.string()) })
        .optional(),
    }),
  ),
  ports: z.array(
    z.object({
      port: z.union([z.number(), z.string()]).optional(),
      protocol: z.string().optional(),
    }),
  ),
});

/** Assert that a rendered policy can reach Errors ingest. */
export function expectErrorsEgress(policy: unknown, scopedPod = false): void {
  const { spec } = Policy.parse(policy);
  const found = spec.egress.some((candidate) => {
    const rule = Rule.safeParse(candidate);
    if (!rule.success) return false;
    const { to, ports } = rule.data;
    if (scopedPod && (to.length !== 1 || ports.length !== 1)) return false;
    return (
      to.some(
        (peer) =>
          peer.namespaceSelector?.matchLabels["kubernetes.io/metadata.name"] ===
            "errors" &&
          (!scopedPod || peer.podSelector?.matchLabels["app"] === "errors"),
      ) && ports.some((port) => port.port === 7371 && port.protocol === "TCP")
    );
  });
  expect(found).toBe(true);
}
