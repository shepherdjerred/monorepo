import { expect, test } from "vitest";
import {
  findResource,
  scoutResources,
} from "@shepherdjerred/homelab/cdk8s/src/scout-test-resources.ts";

const supportRoles = [
  { channel: "web", app: "scout-backend", policy: "scout-egress-netpol" },
  { channel: "discord", app: "scout-gateway", policy: "scout-gateway-netpol" },
  {
    channel: "delivery",
    app: "scout-activity-worker",
    policy: "scout-activity-worker-netpol",
  },
] as const;

const references = {
  beta: {
    web: "wlhr2lyvxxkgc24cemwe7wboca",
    discord: "27fhi7vkqfndpupoy3u6ygmsbe",
    delivery: "di5bjjj5zxmxeunicel6aof2qe",
  },
  prod: {
    web: "abxrefg3zz3vdob5l5qrbdd3zm",
    discord: "loobgaa7adoprjnlbffet4jwdi",
    delivery: "5dxi7wqc3mlnzzopcf7ou5m5iy",
  },
} as const;

const supportRule = {
  to: [
    {
      namespaceSelector: {
        matchLabels: { "kubernetes.io/metadata.name": "support" },
      },
      podSelector: { matchLabels: { app: "support" } },
    },
  ],
  ports: [{ port: 7486, protocol: "TCP" }],
};

test.each(["beta", "prod"] as const)(
  "%s Scout web, Discord and delivery roles get their own Support credentials",
  (stage) => {
    const resources = scoutResources(stage);
    for (const { channel, app, policy } of supportRoles) {
      const delivery = channel === "delivery";
      const name = delivery
        ? `scout-${stage}-scout-support-delivery-${stage}`
        : `scout-${stage}-scout-support-intake-${stage}-${channel}`;
      const ownToken = delivery
        ? "SCOUT_SUPPORT_DELIVERY_TOKEN"
        : "SCOUT_SUPPORT_INTAKE_TOKEN";
      const excludedToken = delivery
        ? "SCOUT_SUPPORT_INTAKE_TOKEN"
        : "SCOUT_SUPPORT_DELIVERY_TOKEN";
      const secret = findResource(resources, "OnePasswordItem", name);
      expect(secret.spec).toEqual(
        expect.objectContaining({
          itemPath: expect.stringMatching(
            new RegExp(`/items/${references[stage][channel]}$`, "u"),
          ),
        }),
      );
      const deploy = findResource(
        resources,
        "Deployment",
        `scout-${stage}-${app}`,
      );
      expect(deploy.spec).toMatchObject({
        template: {
          spec: {
            containers: [
              expect.objectContaining({
                env: expect.arrayContaining([
                  {
                    name: ownToken,
                    valueFrom: {
                      secretKeyRef: {
                        key: "password",
                        name: secret.metadata.name,
                      },
                    },
                  },
                ]),
              }),
            ],
          },
        },
      });
      expect(deploy.spec).toMatchObject({
        template: {
          spec: {
            containers: [
              expect.objectContaining({
                env: expect.not.arrayContaining([
                  expect.objectContaining({ name: excludedToken }),
                ]),
              }),
            ],
          },
        },
      });
      expect(
        findResource(resources, "NetworkPolicy", policy).spec,
      ).toMatchObject({
        podSelector: { matchLabels: { app } },
        egress: expect.arrayContaining([supportRule]),
      });
    }
  },
);
