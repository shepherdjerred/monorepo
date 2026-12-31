import { App } from "cdk8s";
import { beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { createMailboxChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/mailbox/index.ts";
import {
  expectActivationMarkerOnly,
  renderedKinds,
} from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/prepared-chart-assertions.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const MailboxManifest = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({ name: z.string() }).optional(),
});

beforeEach(resetProbeRegistry);

test("a prepared mailbox chart renders only its activation marker", () => {
  expectActivationMarkerOnly(createMailboxChart(new App(), false).toJson());
});

test("an activated mailbox chart renders workload, Mailbox-Automation credentials, IMAPS/HTTPS egress, and finance ingress", () => {
  const raw = createMailboxChart(new App()).toJson();
  expect(renderedKinds(raw)).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
      "postgresql",
      "OnePasswordItem",
    ]),
  );
  const manifests = z.array(MailboxManifest).parse(raw);

  const opItem = manifests.find(
    (manifest) => manifest.kind === "OnePasswordItem",
  );
  expect(opItem).toMatchObject({
    metadata: { name: "mailbox-credentials" },
    spec: {
      itemPath: expect.stringContaining("/items/Mailbox-Automation"),
    },
  });

  const deployment = manifests.find(
    (manifest) =>
      manifest.kind === "Deployment" && manifest.metadata?.name === "mailbox",
  );
  expect(deployment).toMatchObject({
    kind: "Deployment",
    spec: {
      template: {
        spec: {
          containers: expect.arrayContaining([
            expect.objectContaining({
              env: expect.arrayContaining([
                {
                  name: "MAILBOX_FINANCE_TOKEN",
                  valueFrom: {
                    secretKeyRef: {
                      name: "mailbox-credentials",
                      key: "MAILBOX_FINANCE_TOKEN",
                    },
                  },
                },
                {
                  name: "FASTMAIL_EMAIL",
                  valueFrom: {
                    secretKeyRef: {
                      name: "mailbox-credentials",
                      key: "FASTMAIL_EMAIL",
                    },
                  },
                },
                {
                  name: "FASTMAIL_APP_PASSWORD",
                  valueFrom: {
                    secretKeyRef: {
                      name: "mailbox-credentials",
                      key: "FASTMAIL_APP_PASSWORD",
                    },
                  },
                },
                {
                  name: "GMAIL_EMAIL",
                  valueFrom: {
                    secretKeyRef: {
                      name: "mailbox-credentials",
                      key: "GMAIL_EMAIL",
                    },
                  },
                },
                {
                  name: "GMAIL_APP_PASSWORD",
                  valueFrom: {
                    secretKeyRef: {
                      name: "mailbox-credentials",
                      key: "GMAIL_APP_PASSWORD",
                    },
                  },
                },
                {
                  name: "MS_GRAPH_CLIENT_ID",
                  valueFrom: {
                    secretKeyRef: {
                      name: "mailbox-credentials",
                      key: "MS_GRAPH_CLIENT_ID",
                    },
                  },
                },
                {
                  name: "LIVE_EMAIL",
                  valueFrom: {
                    secretKeyRef: {
                      name: "mailbox-credentials",
                      key: "LIVE_EMAIL",
                    },
                  },
                },
                {
                  name: "LIVE_REFRESH_TOKEN",
                  valueFrom: {
                    secretKeyRef: {
                      name: "mailbox-credentials",
                      key: "LIVE_REFRESH_TOKEN",
                    },
                  },
                },
                {
                  name: "OUTLOOK_EMAIL",
                  valueFrom: {
                    secretKeyRef: {
                      name: "mailbox-credentials",
                      key: "OUTLOOK_EMAIL",
                    },
                  },
                },
                {
                  name: "OUTLOOK_REFRESH_TOKEN",
                  valueFrom: {
                    secretKeyRef: {
                      name: "mailbox-credentials",
                      key: "OUTLOOK_REFRESH_TOKEN",
                    },
                  },
                },
              ]),
            }),
          ]),
        },
      },
    },
  });

  const appNetpol = manifests.find(
    (manifest) =>
      manifest.kind === "NetworkPolicy" &&
      manifest.metadata?.name === "mailbox-app-netpol",
  );
  expect(appNetpol).toMatchObject({
    kind: "NetworkPolicy",
    spec: {
      egress: expect.arrayContaining([
        expect.objectContaining({
          ports: [{ protocol: "TCP", port: 443 }],
        }),
        expect.objectContaining({
          ports: [{ protocol: "TCP", port: 993 }],
        }),
      ]),
      ingress: expect.arrayContaining([
        expect.objectContaining({
          from: expect.arrayContaining([
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "finance" },
              },
              podSelector: { matchLabels: { app: "finance" } },
            },
          ]),
          ports: [{ protocol: "TCP", port: 7496 }],
        }),
      ]),
    },
  });
});
