import { expect, test } from "vitest";
import { z } from "zod";
import { platformModel } from "homelab/src/platform-model.ts";
import {
  ProviderBlocksSchema,
  ResourcesSchema,
  VariablesSchema,
  VersionedTerraformSchema,
  useSynthesizedApp,
} from "#src/testing.ts";

const AclRuleSchema = z.strictObject({
  action: z.literal("accept"),
  src: z.array(z.string()).min(1),
  dst: z.array(z.string()).min(1),
  proto: z.string().optional(),
});

const SshRuleSchema = z.strictObject({
  action: z.literal("accept"),
  src: z.array(z.string()).min(1),
  dst: z.array(z.string()).min(1),
  users: z.array(z.string()).min(1),
});

const PolicyTestSchema = z.strictObject({
  src: z.string(),
  accept: z.array(z.string()).optional(),
  deny: z.array(z.string()).optional(),
});

const TailnetPolicySchema = z.strictObject({
  groups: z.record(z.string(), z.array(z.string())),
  tagOwners: z.record(z.string(), z.array(z.string()).min(1)),
  acls: z.array(AclRuleSchema).min(1),
  autoApprovers: z.strictObject({
    routes: z.record(z.string(), z.array(z.string())),
    exitNode: z.array(z.string()),
  }),
  ssh: z.array(SshRuleSchema).min(1),
  tests: z.array(PolicyTestSchema).min(1),
});

const ConfigurationSchema = z.looseObject({
  terraform: VersionedTerraformSchema.extend({
    encryption: z.unknown().optional(),
  }),
  provider: ProviderBlocksSchema,
  variable: VariablesSchema,
  locals: z.strictObject({ policy: TailnetPolicySchema }),
  resource: ResourcesSchema,
});

const readStack = useSynthesizedApp();
const tailscale = () => readStack("tailscale", ConfigurationSchema);

test("tailscale synthesizes a valid JSON policy resource and keeps its lock constraints", () => {
  const { terraform, provider, variable, locals, resource, data, ...rest } =
    tailscale();

  expect(Object.keys(resource).toSorted()).toEqual([
    "tailscale_acl",
    "tailscale_device_tags",
  ]);
  expect(data).toEqual({
    tailscale_device: { jobs: { name: "jobs.tailnet-1a49.ts.net" } },
  });
  expect(resource["tailscale_device_tags"]).toEqual({
    jobs_tags: {
      device_id: "${data.tailscale_device.jobs.node_id}",
      tags: ["tag:assistant"],
      depends_on: ["tailscale_acl.homelab"],
    },
  });
  expect(resource["tailscale_acl"]).toEqual({
    homelab: {
      acl: "${jsonencode(local.policy)}",
      overwrite_existing_content: true,
    },
  });

  // Policy serializes to valid JSON and parses back cleanly.
  const serialized = JSON.stringify(locals.policy);
  expect(TailnetPolicySchema.parse(JSON.parse(serialized))).toEqual(
    locals.policy,
  );

  // Funnel / nodeAttrs and autoApprovers stay disabled by default.
  expect(locals.policy).not.toHaveProperty("nodeAttrs");
  expect(locals.policy.autoApprovers).toEqual({ routes: {}, exitNode: [] });

  expect(provider["tailscale"]).toEqual([
    { tailnet: "${var.tailscale_tailnet}" },
  ]);
  expect(variable["tailscale_tailnet"]).toMatchObject({
    default: "-",
    type: "string",
  });
  expect(terraform).toMatchObject({
    required_version: ">= 1.6.0",
    required_providers: {
      tailscale: { source: "tailscale/tailscale", version: "0.30.0" },
    },
  });
  expect(terraform.encryption).toBeUndefined();
  expect(Object.keys(rest)).toEqual([]);
});

test("no wildcard allow-all ACL exists outside autogroup:admin", () => {
  const { acls } = tailscale().locals.policy;

  for (const rule of acls) {
    expect(rule.src, "wildcard src must never be granted").not.toContain("*");
    const grantsWildcardDst = rule.dst.some((target) =>
      target.startsWith("*:"),
    );
    if (grantsWildcardDst) {
      expect(rule.src).toEqual(["autogroup:admin"]);
    }
  }

  // Account owner keeps full access so an apply cannot lock out the owner.
  expect(acls).toContainEqual({
    action: "accept",
    src: ["autogroup:admin"],
    dst: ["*:*"],
  });
});

test("non-admin members and isolated tags cannot escalate beyond their boundaries", () => {
  const { acls } = tailscale().locals.policy;

  const rulesFor = (src: string) =>
    acls.filter((rule) => rule.src.includes(src));

  // Non-admin humans reach only published web apps on 80/443, never raw nodes or SSH.
  expect(rulesFor("autogroup:members")).toEqual([
    { action: "accept", src: ["autogroup:members"], dst: ["tag:k8s:80,443"] },
  ]);

  // tag:iot and tag:delivery have zero outbound ACL grants.
  expect(rulesFor("tag:iot")).toEqual([]);
  expect(rulesFor("tag:delivery")).toEqual([]);

  // Nothing outside autogroup:admin may reach tag:iot or tag:ci inbound.
  const nonAdminDestinations = acls
    .filter((rule) => !rule.src.includes("autogroup:admin"))
    .flatMap((rule) => rule.dst);
  expect(
    nonAdminDestinations.filter(
      (dst) => dst.startsWith("tag:iot:") || dst.startsWith("tag:ci:"),
    ),
  ).toEqual([]);
});

test("service and cluster tags are scoped to their required ports only", () => {
  const { acls } = tailscale().locals.policy;

  const destinationsFor = (src: string) =>
    acls.filter((rule) => rule.src.includes(src)).flatMap((rule) => rule.dst);

  // K8s operator manages only tag:k8s proxies.
  expect(destinationsFor("tag:k8s-operator")).toEqual(["tag:k8s:*"]);

  // Cluster nodes + proxies reach only required control-plane, scrape, Talos apid, and ingress ports.
  // On the Iris host, tagged or not, they reach the encrypted backup port, never Iris on 443.
  expect(destinationsFor("tag:k8s").toSorted()).toEqual([
    "autogroup:admin:8446",
    "tag:assistant:8446",
    "tag:k8s:10250",
    "tag:k8s:443",
    "tag:k8s:50000",
    "tag:k8s:6443",
    "tag:k8s:9080",
    "tag:k8s:9100",
  ]);
  expect(destinationsFor("tag:k8s")).not.toContain("tag:k8s:22");
  expect(destinationsFor("tag:k8s")).not.toContain("tag:k8s:50001");

  // CI runners reach only the SeaweedFS S3 tofu-state backend on 443.
  expect(destinationsFor("tag:ci")).toEqual(["tag:k8s:443"]);

  // Iris's Mac reaches web services and the Kubernetes API, and no shell.
  expect(destinationsFor("tag:assistant")).toEqual([
    "tag:k8s:443",
    "tag:k8s:6443",
  ]);

  // Monitoring scrapers reach only metrics ports and ICMP on tag:server.
  expect(acls.filter((rule) => rule.src.includes("tag:monitoring"))).toEqual([
    {
      action: "accept",
      src: ["tag:monitoring"],
      dst: ["tag:server:9090,9093,9100,10250"],
    },
    {
      action: "accept",
      src: ["tag:monitoring"],
      proto: "icmp",
      dst: ["tag:server:*"],
    },
  ]);

  // Agents dispatcher reaches only admin workstations on SSH ports 22 and 2222.
  expect(destinationsFor("tag:agents-dispatcher")).toEqual([
    "autogroup:admin:22,2222",
  ]);
});

test("tagOwners match the platform model and prevent operator or member escalation", () => {
  const { policy } = tailscale().locals;
  const { tagOwners } = policy;

  expect(Object.keys(tagOwners).toSorted()).toEqual(
    platformModel.tailnet.tags.toSorted(),
  );

  // Every tag referenced anywhere in the policy has a declared owner.
  const referencedTags = [
    ...new Set(JSON.stringify(policy).match(/tag:[a-z0-9-]+/gu)),
  ];
  for (const tag of referencedTags) {
    expect(tagOwners, `missing tagOwner for ${tag}`).toHaveProperty(tag);
  }

  // Operator identity and privileged non-service tags are admin-owned only.
  for (const adminOnlyTag of [
    "tag:k8s-operator",
    "tag:assistant",
    "tag:ci",
    "tag:iot",
    "tag:monitoring",
    "tag:server",
  ]) {
    expect(tagOwners[adminOnlyTag], adminOnlyTag).toEqual(["autogroup:admin"]);
  }

  // Operator owns default proxy tag and shares cluster service tags with admins.
  expect(tagOwners["tag:k8s"]).toEqual(["tag:k8s-operator"]);
  expect(tagOwners["tag:delivery"]).toEqual([
    "autogroup:admin",
    "tag:k8s-operator",
  ]);
  expect(tagOwners["tag:agents-dispatcher"]).toEqual([
    "autogroup:admin",
    "tag:k8s-operator",
  ]);

  // Non-admin members and wildcards never own any tag.
  for (const [tag, owners] of Object.entries(tagOwners)) {
    expect(owners, tag).not.toContain("autogroup:members");
    expect(owners, tag).not.toContain("*");
  }
});

test("Tailscale SSH restricts root to admin->server and limits members to nonroot self", () => {
  const { ssh } = tailscale().locals.policy;

  expect(
    ssh.map(
      ({ action, src, dst, users }) =>
        `${action} ${src.join(",")} -> ${dst.join(",")}: ${users.join(",")}`,
    ),
  ).toEqual([
    "accept autogroup:admin -> tag:server: autogroup:nonroot,root",
    "accept autogroup:members -> autogroup:self: autogroup:nonroot",
    // Tagging Iris's Mac must not lock its owner out.
    "accept autogroup:admin -> tag:assistant: autogroup:nonroot",
  ]);

  for (const rule of ssh) {
    expect(rule.src).not.toContain("*");
    expect(rule.dst).not.toContain("*");
    if (rule.users.includes("root")) {
      expect(rule.src).toEqual(["autogroup:admin"]);
    }
  }
});

test("policy embeds apply-time Tailscale ACL tests for critical allow and deny paths", () => {
  const { tests } = tailscale().locals.policy;

  expect(tests).toContainEqual({
    src: "tag:k8s",
    accept: [
      "tag:k8s:443",
      "tag:k8s:6443",
      "tag:k8s:10250",
      "tag:k8s:9100",
      "tag:k8s:9080",
      "tag:k8s:50000",
    ],
    deny: ["tag:k8s:22"],
  });
  expect(tests).toContainEqual({
    src: "tag:ci",
    accept: ["tag:k8s:443"],
    deny: ["tag:server:22", "tag:k8s:22"],
  });
  expect(tests).toContainEqual({
    src: "tag:delivery",
    deny: ["tag:k8s:443", "tag:server:22"],
  });
  expect(tests).toContainEqual({
    src: "tag:assistant",
    accept: ["tag:k8s:443", "tag:k8s:6443"],
    deny: ["tag:k8s:22", "tag:k8s:50000", "tag:server:22", "tag:delivery:443"],
  });
  expect(tests).toContainEqual({
    src: "tag:agents-dispatcher",
    deny: [
      "tag:k8s:443",
      "tag:k8s:6443",
      "tag:k8s:22",
      "tag:server:22",
      "tag:delivery:443",
    ],
  });
});
