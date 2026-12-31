import { isIP } from "node:net";
import {
  reportRepeatingFailure,
  type ReportRepeatingFailure,
} from "@shepherdjerred/bugsink-config/server";
import { z } from "zod";
import {
  createProjectedKubernetesReader,
  type KubernetesReader,
} from "./projected-kubernetes-reader.ts";
import {
  TailscaleIngressIdentityError,
  type TailscaleIngressFailureReason,
} from "./tailscale-ingress-error.ts";
import {
  ingressDocumentSchema,
  PodListPageSchema,
  ProxyPodSchema,
  ProxyStatefulSetSchema,
  type ProxyOwner,
  type ProxyPod,
  type ProxyStatefulSet,
} from "./tailscale-ingress-schemas.ts";

export type TailscaleIngressIdentity = {
  readonly namespace: string;
  readonly name: string;
  readonly proxyNamespace: string;
  readonly serviceName: string;
  readonly port: number;
  readonly host: string;
  readonly directory: string;
  readonly parentLabels: Readonly<Record<string, string>>;
};

export type TrustedTailscaleProxyOptions = {
  readonly read?: KubernetesReader | undefined;
  readonly reportFailure?: ReportRepeatingFailure | null | undefined;
  readonly service?: string | undefined;
};

const MAX_POD_ITEMS = 1000;
const POD_LIST_LIMIT = 50;
const VERIFICATION_FAILED_MESSAGE =
  "private ingress identity could not be verified";
const VERIFICATION_UNAVAILABLE_MESSAGE =
  "private ingress identity verification unavailable";

function failVerification(
  message = VERIFICATION_FAILED_MESSAGE,
  reason: TailscaleIngressFailureReason = "verification_failed",
  options?: ErrorOptions,
): never {
  throw new TailscaleIngressIdentityError(message, reason, options);
}

function assertVerified(condition: boolean): void {
  if (!condition) {
    failVerification();
  }
}

function isActiveResource(meta: {
  readonly deletionTimestamp?: string | null | undefined;
}): boolean {
  return (
    meta.deletionTimestamp === undefined || meta.deletionTimestamp === null
  );
}

function hasParentLabels(
  identity: TailscaleIngressIdentity,
  labels: Readonly<Record<string, string>>,
): boolean {
  return Object.entries(identity.parentLabels).every(
    ([key, expected]) => labels[key] === expected,
  );
}

async function collectProxyNamespacePods(
  identity: TailscaleIngressIdentity,
  read: KubernetesReader,
): Promise<ProxyPod[]> {
  const endpoint = `/api/v1/namespaces/${identity.proxyNamespace}/pods`;
  const rawItems: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  do {
    const params = new URLSearchParams({ limit: String(POD_LIST_LIMIT) });
    if (cursor !== undefined) params.set("continue", cursor);
    const page = PodListPageSchema.parse(
      await read(`${endpoint}?${params.toString()}`),
    );
    rawItems.push(...page.items);
    if (rawItems.length > MAX_POD_ITEMS) {
      failVerification(
        VERIFICATION_UNAVAILABLE_MESSAGE,
        "verification_unavailable",
      );
    }
    const nextCursor = page.metadata?.continue;
    cursor =
      nextCursor === undefined || nextCursor.length === 0
        ? undefined
        : nextCursor;
  } while (cursor !== undefined);
  return z.array(ProxyPodSchema).max(MAX_POD_ITEMS).parse(rawItems);
}

function isReadyProxyCandidate(
  identity: TailscaleIngressIdentity,
  pod: ProxyPod,
): boolean {
  if (!hasParentLabels(identity, pod.metadata.labels)) return false;
  if (!isActiveResource(pod.metadata) || pod.status?.phase !== "Running") {
    return false;
  }
  const trueConditions = new Set(
    pod.status.conditions
      .filter((entry) => entry.status === "True")
      .map((entry) => entry.type),
  );
  return trueConditions.has("Ready") && trueConditions.has("ContainersReady");
}

function podAddressesOf(pod: ProxyPod): Set<string> {
  const addresses = new Set<string>();
  if (pod.status?.podIP !== undefined) addresses.add(pod.status.podIP);
  for (const entry of pod.status?.podIPs ?? []) addresses.add(entry.ip);
  return addresses;
}

function assertUniqueNamespaceAddresses(
  identity: TailscaleIngressIdentity,
  pods: readonly ProxyPod[],
): void {
  const seenIps = new Set<string>();
  for (const pod of pods) {
    assertVerified(pod.metadata.namespace === identity.proxyNamespace);
    for (const ip of podAddressesOf(pod)) {
      assertVerified(isIP(ip) !== 0 && !seenIps.has(ip));
      seenIps.add(ip);
    }
  }
}

function findStatefulSetOwner(pod: ProxyPod): ProxyOwner {
  const controllers = pod.metadata.ownerReferences.filter(
    (ref) => ref.controller === true,
  );
  const owner = controllers[0];
  if (
    controllers.length !== 1 ||
    owner?.apiVersion !== "apps/v1" ||
    owner.kind !== "StatefulSet"
  ) {
    failVerification();
  }
  return owner;
}

function statefulSetMatchesIdentity(
  identity: TailscaleIngressIdentity,
  sts: ProxyStatefulSet,
  owner: ProxyOwner,
  ingressUid: string,
): boolean {
  const selector = sts.spec.selector.matchLabels;
  const templateLabels = sts.spec.template.metadata.labels;
  return (
    sts.metadata.name === owner.name &&
    sts.metadata.namespace === identity.proxyNamespace &&
    sts.metadata.uid === owner.uid &&
    isActiveResource(sts.metadata) &&
    hasParentLabels(identity, sts.metadata.labels) &&
    selector["app"] === ingressUid &&
    templateLabels["app"] === ingressUid &&
    hasParentLabels(identity, templateLabels)
  );
}

async function verifyProxyPodController(
  identity: TailscaleIngressIdentity,
  read: KubernetesReader,
  pod: ProxyPod,
  ingressUid: string,
) {
  assertVerified(pod.metadata.labels["app"] === ingressUid);
  const owner = findStatefulSetOwner(pod);
  const statefulSet = ProxyStatefulSetSchema.parse(
    await read(
      `/apis/apps/v1/namespaces/${identity.proxyNamespace}/statefulsets/${encodeURIComponent(owner.name)}`,
    ),
  );
  const selectorLabels = statefulSet.spec.selector.matchLabels;
  assertVerified(
    statefulSetMatchesIdentity(identity, statefulSet, owner, ingressUid) &&
      Object.entries(selectorLabels).every(
        ([key, expected]) => pod.metadata.labels[key] === expected,
      ),
  );
  const address = pod.status?.podIP;
  if (address === undefined || isIP(address) === 0) {
    failVerification();
  }
  return {
    podUid: pod.metadata.uid,
    podName: pod.metadata.name,
    address,
    controllerUid: statefulSet.metadata.uid,
    controllerName: statefulSet.metadata.name,
    selectorEntries: Object.entries(selectorLabels).toSorted(([a], [b]) =>
      a.localeCompare(b),
    ),
  };
}

async function snapshotProxyState(
  identity: TailscaleIngressIdentity,
  schema: ReturnType<typeof ingressDocumentSchema>,
  read: KubernetesReader,
) {
  const ingressPath = `/apis/networking.k8s.io/v1/namespaces/${identity.namespace}/ingresses/${identity.name}`;
  const [rawIngress, pods] = await Promise.all([
    read(ingressPath),
    collectProxyNamespacePods(identity, read),
  ]);
  const ingress = schema.parse(rawIngress);
  assertVerified(
    ingress.metadata.name === identity.name &&
      ingress.metadata.namespace === identity.namespace &&
      isActiveResource(ingress.metadata) &&
      ingress.metadata.annotations["tailscale.com/funnel"] !== "true",
  );
  assertUniqueNamespaceAddresses(identity, pods);
  const readyPods = pods.filter((pod) => isReadyProxyCandidate(identity, pod));
  assertVerified(readyPods.length > 0);
  const verified = await Promise.all(
    readyPods.map((pod) =>
      verifyProxyPodController(identity, read, pod, ingress.metadata.uid),
    ),
  );
  const controllerUids = new Set(verified.map((item) => item.controllerUid));
  assertVerified(controllerUids.size === 1);
  return {
    ingressUid: ingress.metadata.uid,
    ingressNamespace: ingress.metadata.namespace,
    ingressName: ingress.metadata.name,
    tags: ingress.metadata.annotations["tailscale.com/tags"] ?? "",
    funnel: ingress.metadata.annotations["tailscale.com/funnel"] ?? "",
    proxies: verified.toSorted((a, b) => a.podUid.localeCompare(b.podUid)),
  };
}

/**
 * Fence the current Tailscale Ingress UID, StatefulSet owner chain, and ready
 * proxy Pod IP twice for each human request without caching addresses.
 */
export function createTrustedTailscaleProxyAddresses(
  identity: TailscaleIngressIdentity,
  options: TrustedTailscaleProxyOptions = {},
): () => Promise<string[]> {
  const service = options.service ?? identity.serviceName;
  const read =
    options.read ??
    createProjectedKubernetesReader({
      directory: identity.directory,
      service,
    });
  const reportFailure =
    options.reportFailure === undefined
      ? reportRepeatingFailure
      : options.reportFailure;
  const schema = ingressDocumentSchema(identity);

  return async () => {
    try {
      const first = await snapshotProxyState(identity, schema, read);
      const second = await snapshotProxyState(identity, schema, read);
      assertVerified(Bun.deepEquals(first, second));
      return second.proxies.map((proxy) => proxy.address);
    } catch (error) {
      if (reportFailure !== null) {
        reportFailure("ingress_identity_verification_failed", error, {
          operation: "ingress-identity",
          service,
        });
      }
      if (error instanceof TailscaleIngressIdentityError) {
        throw error;
      }
      failVerification(
        VERIFICATION_UNAVAILABLE_MESSAGE,
        "verification_unavailable",
        { cause: error },
      );
    }
  };
}
