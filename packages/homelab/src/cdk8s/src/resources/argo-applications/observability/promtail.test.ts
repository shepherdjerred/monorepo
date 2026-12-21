import { App, Chart } from "cdk8s";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  createPromtailApp,
  KUBE_NETWORK_POLICIES_DROP_REASON,
  KUBE_NETWORK_POLICIES_KEEP_PATTERN,
} from "./promtail.ts";

const PromtailAppSchema = z.object({
  kind: z.literal("Application"),
  metadata: z.object({ name: z.literal("promtail") }),
  spec: z.object({
    source: z.object({
      helm: z.object({
        valuesObject: z.object({
          config: z.object({
            clients: z.array(z.object({ url: z.string() })),
            snippets: z.object({
              pipelineStages: z.array(z.record(z.string(), z.unknown())),
            }),
          }),
        }),
      }),
    }),
  }),
});

describe("Promtail kube-network-policies noise filter", () => {
  test("renders cri followed by match/drop stage in ArgoCD Application Helm values", () => {
    const app = new App();
    const chart = new Chart(app, "promtail-test");
    createPromtailApp(chart);

    const rendered = chart.toJson();
    const application = rendered.find((doc) => doc.kind === "Application");
    const parsed = PromtailAppSchema.parse(application);
    const stages =
      parsed.spec.source.helm.valuesObject.config.snippets.pipelineStages;

    expect(stages).toEqual([
      { cri: {} },
      {
        match: {
          selector: `{namespace="kube-system", container="kube-network-policies"} !~ "${KUBE_NETWORK_POLICIES_KEEP_PATTERN}"`,
          action: "drop",
          drop_counter_reason: KUBE_NETWORK_POLICIES_DROP_REASON,
        },
      },
    ]);
  });

  test("retains every denial, context, policy-limit, and warning/error line while dropping hex dumps and allow chatter", () => {
    const keepRegex = new RegExp(KUBE_NETWORK_POLICIES_KEEP_PATTERN, "u");

    const mustKeep = [
      'I1115 04:15:39.949780       1 engine.go:57] "Packet denied by egress policy" id=4211',
      'I1120 06:59:00.1 1 engine.go:68] "Packet denied by ingress policy" id=7',
      'I1221 19:19:55.237216       1 logging.go:67] "Evaluating packet" id=18047330 direction="Egress" srcPod="tailscale/ts-artifacts-0" dstPod="external" packet=<',
      'I1115 04:15:39.000000       1 networkpolicy.go:92] "Pod has limited all egress traffic" pod="scout-prod/main-0"',
      'E1221 19:19:55.000000       1 controller.go:100] "Failed to process packet" err="timeout"',
      'W1221 19:19:55.000000       1 controller.go:101] "Queue approaching limit"',
    ];
    for (const line of mustKeep) {
      expect(keepRegex.test(line)).toBe(true);
    }

    const mustDrop = [
      "\t[18047330] 10.244.2.23:58165 192.168.139.3:63208 UDP",
      "\t00000000  54 53 f0 9f 92 ac a1 67  ad d8 ba c5 04 57 28 67  |TS.....g.....W(g|",
      " >",
      'I1221 19:19:55.237112       1 networkpolicy.go:190] "Ingress NetworkPolicies does not apply" id=18047329',
      'I1221 19:19:55.237118       1 engine.go:72] "Packet accepted by policy" id=18047329',
      'I1221 19:19:55.237159       1 controller.go:281] "Finished syncing packet" id=18047329 duration="170.893µs" verdict="accept"',
      'I1221 19:19:55.237198       1 controller.go:265] "Processing sync for packet" id=18047330',
      'I1221 19:19:55.237235       1 networkpolicy.go:396] "Pod is not allowed to connect to port" id=18047330 pod="tailscale/ts-artifacts-0" port=63208',
      'I1221 19:19:55.237240       1 networkpolicy.go:412] "Pod is allowed to connect because of Pod and Namespace selectors" id=18047329',
    ];
    for (const line of mustDrop) {
      expect(keepRegex.test(line)).toBe(false);
    }
  });
});
