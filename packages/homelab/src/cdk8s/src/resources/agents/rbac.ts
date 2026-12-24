import type { Chart } from "cdk8s";
import { ServiceAccount } from "cdk8s-plus-31";
import {
  KubeRole,
  KubeRoleBinding,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";

export const AGENTS_TAILSCALE_STATE_SECRET = "agents-dispatcher-ts-state";

export function createAgentsRbac(chart: Chart): ServiceAccount {
  const serviceAccount = new ServiceAccount(chart, "agents-sa", {
    metadata: { name: "agents" },
    automountToken: true,
  });

  new KubeRole(chart, "agents-tailscale-state-role", {
    metadata: { name: "agents-tailscale-state", namespace: "agents" },
    rules: [
      {
        apiGroups: [""],
        resources: ["secrets"],
        verbs: ["create"],
      },
      {
        apiGroups: [""],
        resources: ["secrets"],
        resourceNames: [AGENTS_TAILSCALE_STATE_SECRET],
        verbs: ["get", "patch", "update"],
      },
      {
        apiGroups: [""],
        resources: ["events"],
        verbs: ["get", "create", "patch"],
      },
    ],
  });

  new KubeRoleBinding(chart, "agents-tailscale-state-binding", {
    metadata: { name: "agents-tailscale-state", namespace: "agents" },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "Role",
      name: "agents-tailscale-state",
    },
    subjects: [
      {
        kind: "ServiceAccount",
        name: serviceAccount.name,
        namespace: "agents",
      },
    ],
  });

  return serviceAccount;
}
