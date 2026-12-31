import { platformModel, tailnetTagOwners } from "homelab/src/platform-model.ts";

/** The account owner and any other tailnet admin. */
const ADMINS = "autogroup:admin";

/**
 * The tag of the Kubernetes operator's OAuth client. The platform model
 * declares the tags the operator's proxies and the cluster's workloads carry,
 * not which of them is the operator's own identity.
 */
const OPERATOR = "tag:k8s-operator";

/**
 * The tailnet policy (ACLs) the `tailscale` stack applies.
 *
 * WHY: the tailnet previously had no restrictive policy, so every device could
 * reach every other device (implicit allow-all). Once a policy file exists,
 * Tailscale enforces deny-by-default and only the rules below are permitted.
 * This removes blanket "every tailnet device is fully trusted" access.
 *
 * The stack hands this object to OpenTofu's `jsonencode`, which writes object
 * keys sorted, so the applied policy text does not depend on the key order
 * here. Keys are kept in the order the policy was first written.
 *
 * Deeper per-service hardening (give each ingress its own tag so e.g. argocd
 * is reachable by admins only) requires tagging ingresses individually in
 * cdk8s (TailscaleIngress) — tracked as a follow-up in the runbook.
 */
export const TAILNET_POLICY = {
  // People. The account owner is already in autogroup:admin, so no group is
  // required for a solo tailnet. Add trusted humans here if the tailnet is shared.
  groups: {},

  // Who may assign each tag: one entry per tag of the platform model
  // (`tailnet.tags`). The K8s operator's OAuth client must be able to own
  // tag:k8s (it tags the ingress/proxy devices it creates) and shares every
  // tag a cluster tailnet service declares for itself, such as Delivery's
  // tag:delivery and the agents dispatcher sidecar's tag:agents-dispatcher;
  // admins assign the rest.
  tagOwners: tailnetTagOwners({ admins: ADMINS, operator: OPERATOR }),

  acls: [
    // Owner / tailnet admins: full access. Prevents lockout.
    { action: "accept", src: ["autogroup:admin"], dst: ["*:*"] },

    // Other human members: ONLY the published web apps. The operator's ingress
    // proxies (tag:k8s) serve every *.ts.net service on 80/443. Non-admin
    // humans do NOT get the raw node, the Kubernetes API, or SSH. This is the
    // core change from "all devices trusted".
    { action: "accept", src: ["autogroup:members"], dst: ["tag:k8s:80,443"] },

    // The K8s operator manages the ingress/proxy devices it creates.
    { action: "accept", src: ["tag:k8s-operator"], dst: ["tag:k8s:*"] },

    // Monitoring scrapers: node/exporter/kubelet metrics + ICMP. Nothing else.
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

    // Cluster components (tag:k8s — the k8s NODE itself plus the operator's
    // ingress proxies) reach published *.ts.net ingresses on 443 OVER THE TAILNET.
    // Two critical paths depend on this and would otherwise be dropped by
    // deny-by-default (verified via /acl/validate: tag:k8s -> tag:k8s:443 = Drop
    // without this rule):
    //   * CI/tofu runs on the tag:k8s node and reaches
    //     seaweedfs-s3.tailnet-1a49.ts.net — the SeaweedFS S3 backend that stores
    //     OpenTofu state for EVERY stack. Losing this breaks `tofu apply`/`plan`
    //     for cloudflare, github, seaweedfs, AND tailscale.
    //   * ArgoCD pulls Helm charts from charts.tailnet-1a49.ts.net. Losing
    //     this breaks chart pulls / deployments.
    // Both targets are tag:k8s operator ingresses on 443. (The state backend
    // uses the *.ts.net tailnet endpoint deliberately — see homelab-stack.ts —
    // not the in-cluster service, so the traffic is tailnet traffic subject to
    // this ACL.)
    { action: "accept", src: ["tag:k8s"], dst: ["tag:k8s:443"] },

    // Kubernetes workers reach the API Service through its control-plane
    // Tailscale endpoint on TCP 6443. The API server reaches worker kubelets
    // over TCP 10250 for exec, logs, and port-forward streams. Both are
    // required after a worker reports its Tailscale address as InternalIP.
    // Prometheus (on torvalds) scrapes node-exporter on TCP 9100 and the
    // `kube-network-policies` enforcer (`kube-system/kube-flannel`) on TCP 9080:
    // both run hostNetwork and bind the node's Tailscale InternalIP, so any
    // cross-node scrape is tailnet traffic subject to this ACL. Without 9100
    // and 9080 here, every worker joined after torvalds fails cross-node host
    // scrapes (verified: liskov's node-exporter timed out for its first ~18h
    // while kubelet on 10250 scraped fine — NodeExporterDown, 2026-07-26;
    // liskov's kube-network-policies timed out on 9080 — TargetDown, 2026-11-21).
    // 50000 is Talos apid: the committed talosconfig endpoint is torvalds, so
    // every `talosctl -n <worker>` call is torvalds' apid dialing the worker's
    // apid over the tailnet. Same gap class as 9100 above — without it,
    // `talosctl health` and any discovery-addressed fleet operation time out
    // against every worker (verified against liskov, 2026-08-28). trustd
    // (50001) is deliberately absent: workers correctly refuse it.
    {
      action: "accept",
      src: ["tag:k8s"],
      dst: [
        "tag:k8s:6443",
        "tag:k8s:10250",
        "tag:k8s:9100",
        "tag:k8s:9080",
        "tag:k8s:50000",
      ],
    },

    // A dedicated CI runner tagged tag:ci (none today — CI currently runs on the
    // tag:k8s node above) would also need the tofu-state backend on 443.
    { action: "accept", src: ["tag:ci"], dst: ["tag:k8s:443"] },

    // Agents dispatcher sidecar (`agents-dispatcher`, tag:agents-dispatcher):
    // personal workstations (`karpathy`, `macbook`, `desktop`) remain untagged
    // user-owned devices to preserve Tailscale user identity on ingresses;
    // `karpathy`/`macbook` accept SSH on port 2222 (alongside Tailscale SSH on
    // port 22) and Windows `desktop` accepts OpenSSH on port 22.
    {
      action: "accept",
      src: ["tag:agents-dispatcher"],
      dst: ["autogroup:admin:22,2222"],
    },

    // The repo worker's daily `iris-backup-daily` Schedule fetches an encrypted
    // backup from the Iris host (`jobs`). It matches as an admin device until it
    // is tagged and as tag:assistant after, so tagging can't stop backups. That port
    // serves the backup alone, behind its own token, and the worker cannot
    // decrypt it. Iris itself answers on 443, which stays closed to tag:k8s.
    {
      action: "accept",
      src: ["tag:k8s"],
      dst: ["autogroup:admin:8446", "tag:assistant:8446"],
    },

    // Iris's Mac (`jobs`, tag:assistant). It runs an agent that reads untrusted
    // text, so it must not act as its owner on the tailnet: it reaches the
    // published web services and the Kubernetes API (for `toolkit mc`), with no
    // SSH and no path to workstations. A tagged node sends no
    // `Tailscale-User-Login`; Feeds and Artifacts take its limited tokens.
    {
      action: "accept",
      src: ["tag:assistant"],
      dst: ["tag:k8s:443", "tag:k8s:6443"],
    },

    // tag:iot intentionally gets NO inbound or outbound access, and tag:ci gets
    // no *inbound* access (deny-by-default): appliances are sources only,
    // nothing reaches into them, and they cannot reach the infrastructure.
  ],

  // Let the operator self-approve any subnet routes it advertises (none today).
  autoApprovers: {
    routes: {},
    exitNode: [],
  },

  // Tailscale SSH:
  //   1. Admins -> tagged servers (e.g. future tag:server nodes).
  //   2. Any member may Tailscale-SSH into their OWN devices (autogroup:self) as
  //      a non-root user. The owner's Macs (MacBook, the karpathy agent host)
  //      form a Herdr machine mesh over these long-lived sessions, so this is
  //      `accept`: check mode's periodic browser re-authentication would stall
  //      every reconnect between them. Root stays off this path.
  //      (Windows has no Tailscale SSH server, so it uses regular sshd, already
  //      covered by the autogroup:admin -> *:* acl above.)
  //   3. Admins -> Iris's Mac (tag:assistant) as a non-root user. A tagged node
  //      is nobody's own device, so rule 2 stops covering it; without this rule
  //      tagging the Mac would lock its owner out. No rule has it as a source.
  ssh: [
    {
      action: "accept",
      src: ["autogroup:admin"],
      dst: ["tag:server"],
      users: ["autogroup:nonroot", "root"],
    },
    {
      action: "accept",
      src: ["autogroup:members"],
      dst: ["autogroup:self"],
      users: ["autogroup:nonroot"],
    },
    {
      action: "accept",
      src: ["autogroup:admin"],
      dst: ["tag:assistant"],
      users: ["autogroup:nonroot"],
    },
  ],

  // NOTE: Funnel is intentionally NOT granted. The prior console policy granted
  // `funnel` to autogroup:members and tag:k8s by default, but nothing uses Funnel
  // (all TailscaleIngress resources are tailnet-only), so this policy drops it —
  // public internet exposure stays off by default. Add a `nodeAttrs` funnel grant
  // here if a service ever needs to be published via Funnel.

  // Assertions evaluated by Tailscale on every apply; a failing test blocks the
  // change. Tag-sourced tests are unambiguous; add user-identity tests with
  // your real login once known (see runbook).
  tests: [
    // Delivery's operator-managed ingress exposes only the operator UI. Existing
    // admin access covers it; tagged workloads receive no new tailnet grant.
    { src: "tag:delivery", deny: ["tag:k8s:443", "tag:server:22"] },
    { src: "tag:ci", deny: ["tag:delivery:443"] },
    { src: "tag:k8s-operator", accept: ["tag:k8s:443"] },
    {
      src: "tag:monitoring",
      accept: ["tag:server:9100"],
      deny: ["tag:server:22"],
    },
    // CRITICAL: the cluster node + proxies (tag:k8s) MUST reach tailnet ingresses
    // on 443, the control-plane API endpoint on 6443, worker kubelets on 10250,
    // node-exporter on 9100 and kube-network-policies on 9080 (cross-node
    // InternalIP scrapes), and Talos apid on 50000 (talosctl proxies worker
    // calls through the endpoint node's apid). A future edit that drops any
    // path fails here before it can break cluster operations.
    {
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
    },
    // NOTE: the "non-admin members reach only the published web apps" invariant
    // is enforced by the `autogroup:members -> tag:k8s:80,443` acl above, but it
    // CANNOT be expressed as a Tailscale ACL test: a test `src` must be a concrete
    // user or tag — the validator rejects `autogroup:members` as a test source —
    // and this solo tailnet has no non-admin member account to name instead.
    // Re-add a user-identity test here if a non-admin human is added to the tailnet.

    // CI must keep reaching the SeaweedFS S3 tofu-state backend (tag:k8s:443)
    // but nothing more — guards against accidentally dropping the tag:ci grant
    // above (which would break tofu apply for every stack) or widening it.
    {
      src: "tag:ci",
      accept: ["tag:k8s:443"],
      deny: ["tag:server:22", "tag:k8s:22"],
    },
    // Iris reaches web services and the Kubernetes API, and no shell anywhere.
    {
      src: "tag:assistant",
      accept: ["tag:k8s:443", "tag:k8s:6443"],
      deny: [
        "tag:k8s:22",
        "tag:k8s:50000",
        "tag:server:22",
        "tag:delivery:443",
      ],
    },
    // The agents dispatcher sidecar may reach only admin workstations on SSH
    // ports (22, 2222), never cluster nodes, ingresses, or servers.
    {
      src: "tag:agents-dispatcher",
      deny: [
        "tag:k8s:443",
        "tag:k8s:6443",
        "tag:k8s:22",
        "tag:server:22",
        "tag:delivery:443",
      ],
    },
  ],
} as const;

/**
 * A rule may name only a tag that has an owner. Tailscale refuses a policy
 * that does not, but at apply; this refuses it at synthesis.
 */
const ownerless = [
  ...new Set(JSON.stringify(TAILNET_POLICY).match(/tag:[a-z0-9-]+/gu)),
].filter((tag) => !platformModel.tailnet.tags.includes(tag));
if (ownerless.length > 0)
  throw new Error(
    `The tailnet policy names tags platform-model.json does not declare: ${ownerless.join(", ")}`,
  );
