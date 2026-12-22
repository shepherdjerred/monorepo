import type * as KubernetesClient from "@kubernetes/client-node";
import {
  V1Job,
  V1JobSpec,
  V1LabelSelector,
  V1ObjectMeta,
  V1PodSpec,
  V1PodTemplateSpec,
} from "@kubernetes/client-node";
import { beforeEach, expect, test, vi } from "vitest";
import { imageRefreshJobManifest } from "@shepherdjerred/ops-model/image-refresh-job.ts";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  read: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
}));
vi.mock("#lib/delivery/client.ts", () => ({ deliveryRequest: mocks.request }));
vi.mock("@kubernetes/client-node", async () => {
  const actual = await vi.importActual<typeof KubernetesClient>(
    "@kubernetes/client-node",
  );
  return {
    ...actual,
    BatchV1Api: vi.fn(),
    KubeConfig: class {
      loadFromCluster() {
        return null;
      }
      makeApiClient() {
        return {
          readNamespacedJob: mocks.read,
          createNamespacedJob: mocks.create,
          patchNamespacedJob: mocks.patch,
        };
      }
    },
  };
});
import { imageRefreshJobActivities as activities } from "./job.ts";

const id = "c0c988d5-1111-4111-8111-111111111111";
const runnerImage = `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`;
const expected = imageRefreshJobManifest({ intentId: id, runnerImage });
const liveJob = () => ({
  ...structuredClone(expected),
  metadata: {
    ...structuredClone(expected.metadata),
    uid: "job-uid",
    resourceVersion: "42",
  },
});
const requested = {
  id,
  runnerImage,
  state: "requested",
  jobNamespace: null,
  jobName: null,
  jobUid: null,
  specFingerprint: null,
};
const bound = {
  ...requested,
  state: "bound",
  jobNamespace: expected.metadata.namespace,
  jobName: expected.metadata.name,
  jobUid: "job-uid",
  specFingerprint:
    expected.metadata.annotations["delivery.shepherdjerred.com/fingerprint"],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.request.mockResolvedValue(requested);
});
test("a recovered intent is blocked without reading or admitting its old Job", async () => {
  mocks.request.mockResolvedValue({ ...bound, state: "canceled" });
  await expect(activities.admitImageRefreshJob(id)).resolves.toBeNull();
  await expect(activities.describeImageRefreshJob(id)).resolves.toBe(
    "canceled",
  );
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.patch).not.toHaveBeenCalled();
});
test("an in-flight Job read only becomes canceled after confirmed recovery", async () => {
  const unavailable = new Error("Kubernetes unavailable");
  mocks.request
    .mockResolvedValueOnce(bound)
    .mockResolvedValueOnce({ ...bound, state: "canceled" });
  mocks.read.mockRejectedValueOnce(unavailable);
  await expect(activities.describeImageRefreshJob(id)).resolves.toBe(
    "canceled",
  );
  mocks.request.mockResolvedValueOnce(bound).mockResolvedValueOnce(bound);
  mocks.read.mockRejectedValueOnce(unavailable);
  await expect(activities.describeImageRefreshJob(id)).rejects.toBe(
    unavailable,
  );
  mocks.request
    .mockResolvedValueOnce(bound)
    .mockResolvedValueOnce({ ...bound, state: "canceled" });
  mocks.read.mockRejectedValueOnce(unavailable);
  await expect(activities.admitImageRefreshJob(id)).resolves.toBeNull();
});
test("an uncertain create is not followed by a second create in readback", async () => {
  mocks.read
    .mockRejectedValueOnce({ code: 404 })
    .mockResolvedValueOnce(liveJob());
  mocks.create.mockRejectedValueOnce(new Error("response lost"));
  await expect(activities.createImageRefreshJob(id)).rejects.toThrow(
    "response lost",
  );
  expect(await activities.readImageRefreshJob(id)).toMatchObject({
    uid: "job-uid",
    requestId: id,
  });
  expect(mocks.create).toHaveBeenCalledTimes(1);
});
test("queue admission checks Delivery's binding and uses UID/resourceVersion CAS", async () => {
  mocks.request.mockResolvedValue(bound);
  mocks.read.mockResolvedValue(liveJob());
  await activities.admitImageRefreshJob(id);
  expect(mocks.patch).toHaveBeenCalledTimes(1);
  const body = mocks.patch.mock.calls[0]?.[0].body;
  expect(body).toContainEqual({
    op: "test",
    path: "/metadata/uid",
    value: "job-uid",
  });
  expect(body).toContainEqual({
    op: "test",
    path: "/metadata/resourceVersion",
    value: "42",
  });
  expect(body).toContainEqual({
    op: "add",
    path: "/metadata/labels/kueue.x-k8s.io~1queue-name",
    value: "delivery",
  });
});
test("queue admission refuses unbound or replaced Jobs", async () => {
  await expect(activities.admitImageRefreshJob(id)).rejects.toThrow(
    "not durably bound",
  );
  mocks.request.mockResolvedValue(bound);
  mocks.read.mockResolvedValue({
    ...liveJob(),
    metadata: { ...liveJob().metadata, uid: "different" },
  });
  await expect(activities.admitImageRefreshJob(id)).rejects.toThrow(
    "incarnation changed",
  );
  expect(mocks.patch).not.toHaveBeenCalled();
});

test("cancellation evidence refuses a replaced, queued or unsuspended Job", async () => {
  mocks.read.mockResolvedValue(liveJob());
  expect(
    await activities.assertUnqueuedImageRefreshJob({ id, uid: "job-uid" }),
  ).toMatchObject({ uid: "job-uid" });
  await expect(
    activities.assertUnqueuedImageRefreshJob({ id, uid: "other" }),
  ).rejects.toThrow("replaced");
  const queued = liveJob();
  Object.assign(queued.metadata.labels, {
    "kueue.x-k8s.io/queue-name": "delivery",
  });
  mocks.read.mockResolvedValue(queued);
  await expect(
    activities.assertUnqueuedImageRefreshJob({ id, uid: "job-uid" }),
  ).rejects.toThrow("queued");
});

test("accepts real @kubernetes/client-node V1Job instances with K8s defaults and Kueue metadata", async () => {
  const plain = liveJob();
  const unqueuedV1Job = Object.assign(new V1Job(), {
    ...plain,
    metadata: Object.assign(new V1ObjectMeta(), plain.metadata),
    spec: Object.assign(new V1JobSpec(), {
      ...plain.spec,
      podReplacementPolicy: "TerminatingOrFailed",
      selector: Object.assign(new V1LabelSelector(), {
        matchLabels: { "batch.kubernetes.io/controller-uid": "job-uid" },
      }),
      template: Object.assign(new V1PodTemplateSpec(), {
        metadata: Object.assign(
          new V1ObjectMeta(),
          plain.spec.template.metadata,
        ),
        spec: Object.assign(new V1PodSpec(), plain.spec.template.spec),
      }),
    }),
  });
  mocks.read.mockResolvedValueOnce(unqueuedV1Job);
  expect(await activities.readImageRefreshJob(id)).toMatchObject({
    uid: "job-uid",
    requestId: id,
  });

  const admittedV1Job = Object.assign(new V1Job(), {
    ...plain,
    metadata: Object.assign(new V1ObjectMeta(), {
      ...plain.metadata,
      labels: {
        ...plain.metadata.labels,
        "kueue.x-k8s.io/queue-name": "delivery",
      },
    }),
    spec: Object.assign(new V1JobSpec(), {
      ...plain.spec,
      suspend: false,
      podReplacementPolicy: "TerminatingOrFailed",
      selector: Object.assign(new V1LabelSelector(), {
        matchLabels: { "batch.kubernetes.io/controller-uid": "job-uid" },
      }),
      template: Object.assign(new V1PodTemplateSpec(), {
        metadata: Object.assign(new V1ObjectMeta(), {
          annotations: {
            "kueue.x-k8s.io/workload": `job-${expected.metadata.name}-0d6d9`,
          },
          labels: {
            ...plain.spec.template.metadata.labels,
            "batch.kubernetes.io/controller-uid": "job-uid",
            "batch.kubernetes.io/job-name": expected.metadata.name,
            "kueue.x-k8s.io/cluster-queue-name": "delivery",
            "kueue.x-k8s.io/local-queue-name": "delivery",
            "kueue.x-k8s.io/podset": "main",
          },
        }),
        spec: Object.assign(new V1PodSpec(), plain.spec.template.spec),
      }),
    }),
  });
  mocks.request.mockResolvedValue(bound);
  mocks.read.mockResolvedValueOnce(admittedV1Job);
  await expect(activities.describeImageRefreshJob(id)).resolves.toBe("running");
});
