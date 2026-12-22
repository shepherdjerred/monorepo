import { expect, test } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assertImageRefreshJob, imageRefreshJobManifest } from "./job.ts";

async function resolveBashExecutable(): Promise<string> {
  if (process.platform !== "win32") return "/bin/bash";
  for (const candidate of [
    String.raw`C:\Program Files\Git\bin\bash.exe`,
    String.raw`C:\Program Files\Git\usr\bin\bash.exe`,
  ]) {
    if (await Bun.file(candidate).exists()) return candidate;
  }
  return "bash";
}

function toPosixPath(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

function quoteBashPath(filePath: string): string {
  return `'${toPosixPath(filePath).replaceAll("'", String.raw`'\''`)}'`;
}

const request = {
  intentId: "c0c988d5-1111-4111-8111-111111111111",
  runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`,
};
function job() {
  const result = imageRefreshJobManifest(request);
  return { ...result, metadata: { ...result.metadata, uid: "job-uid" } };
}
test("refresh runner completes its bootstrap without a GitHub token", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "image-refresh-test-"));
  try {
    const workspace = path.join(directory, "workspace");
    const mise = path.join(directory, "mise");
    await mkdir(path.join(mise, "installs"), { recursive: true });
    const fakeBun = path.join(directory, "image-refresh-bun");
    await writeFile(
      fakeBun,
      `#!/bin/bash\nif [ "\${1:-}" = -e ]; then printf '%s' '${"a".repeat(40)}'; else echo BOOTSTRAP_COMPLETE; fi\n`,
      { mode: 0o755 },
    );
    const bunxLog = path.join(directory, "bunx.log");
    const envFile = path.join(directory, "functions.sh");
    await writeFile(
      envFile,
      `git() { if [ "\${3:-}" = rev-parse ]; then printf '%s\\n' '${"a".repeat(40)}'; fi; }\nmise() { [ -z "\${GH_TOKEN+x}" ] || return 1; if [ "\${1:-}" = bin-paths ]; then echo /usr/bin; fi; }\nbun() { :; }\nbunx() { printf '%s\\n' "$*" >> ${quoteBashPath(bunxLog)}; }\n`,
    );
    const source = await readFile(
      new URL("../../../../ci/ci-image/image-refresh-run.sh", import.meta.url),
      "utf8",
    );
    const script = source
      .replaceAll("/usr/local/bin/image-refresh-bun", quoteBashPath(fakeBun))
      .replaceAll("/workspace", quoteBashPath(workspace))
      .replaceAll("/opt/mise", quoteBashPath(mise));
    const scriptFile = path.join(directory, "run.sh");
    await writeFile(scriptFile, script);
    const {
      GH_TOKEN: _token,
      GITHUB_DOWNLOAD_TOKEN: _download,
      ...environment
    } = Bun.env;
    const result = spawnSync(await resolveBashExecutable(), [scriptFile], {
      env: {
        ...environment,
        GH_TOKEN: "fixture-token",
        BASH_ENV: toPosixPath(envFile),
      },
      encoding: "utf8",
      windowsHide: true,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("BOOTSTRAP_COMPLETE");
    const bunxCalls = await readFile(bunxLog, "utf8");
    expect(bunxCalls).toContain("turbo run generate");
    expect(bunxCalls).toContain("--filter=@homelab/cdk8s...");
    expect(bunxCalls).toContain("--filter=@shepherdjerred/delivery...");
    expect(bunxCalls).not.toContain("tasknotes-windows");
    expect(
      job().spec.template.spec.containers[0]!.env.map((entry) => entry.name),
    ).not.toContain("GITHUB_DOWNLOAD_TOKEN");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("reconstructs the exact approved Job and accepts bound queue admission", () => {
  const original = job();
  expect(() =>
    assertImageRefreshJob(original, request, "job-uid"),
  ).not.toThrow();
  const admitted = structuredClone(original);
  Object.assign(admitted.metadata.labels, {
    "kueue.x-k8s.io/queue-name": "delivery",
  });
  admitted.spec.suspend = false;
  expect(() =>
    assertImageRefreshJob(admitted, request, "job-uid"),
  ).not.toThrow();
});
test("accepts Kubernetes default volume modes while rejecting different explicit modes", () => {
  const actual = job();
  for (const volume of actual.spec.template.spec.volumes) {
    const source = volume.projected ?? volume.configMap;
    if (source !== undefined) Object.assign(source, { defaultMode: 420 });
  }
  expect(() => assertImageRefreshJob(actual, request, "job-uid")).not.toThrow();
  const token = actual.spec.template.spec.volumes.find(
    (volume) => volume.name === "token",
  );
  Object.assign(token!.projected!, { defaultMode: 384 });
  expect(() => assertImageRefreshJob(actual, request, "job-uid")).toThrow(
    /pod specification/u,
  );
});
test("rejects forged annotation with changed command or secret grants", () => {
  const changed = job();
  changed.spec.template.spec.containers[0]!.command = ["/bin/sh", "-c", "env"];
  expect(() => assertImageRefreshJob(changed, request, "job-uid")).toThrow(
    /pod specification/u,
  );
  const extra = job();
  extra.spec.template.spec.initContainers[0]!.volumeMounts.push({
    name: "workspace",
    mountPath: "/workspace",
  });
  expect(() => assertImageRefreshJob(extra, request, "job-uid")).toThrow(
    /pod specification/u,
  );
  const otherBundle = job();
  const ca = otherBundle.spec.template.spec.volumes.find(
    (volume) => volume.name === "ca",
  );
  Object.assign(ca!.configMap!, { name: "other-ca-bundle" });
  expect(() => assertImageRefreshJob(otherBundle, request, "job-uid")).toThrow(
    /pod specification/u,
  );
});
test("rejects mismatched UID, selector or a started unqueued Job", () => {
  const original = job();
  expect(() => assertImageRefreshJob(original, request, "other")).toThrow(
    /identity/u,
  );
  const malicious = job();
  Object.assign(malicious.spec, {
    selector: {
      matchLabels: { "batch.kubernetes.io/controller-uid": "different" },
    },
  });
  expect(() => assertImageRefreshJob(malicious, request, "job-uid")).toThrow(
    /selector/u,
  );
  const started = job();
  started.spec.suspend = false;
  expect(() => assertImageRefreshJob(started, request, "job-uid")).toThrow(
    /suspended/u,
  );
});

test("accepts Kubernetes defaults but rejects extra policy and injected pod fields", () => {
  const current = job();
  Object.assign(current.spec, {
    completionMode: "NonIndexed",
    manualSelector: false,
    selector: {
      matchLabels: { "batch.kubernetes.io/controller-uid": "job-uid" },
    },
  });
  Object.assign(current.spec.template.metadata.labels, {
    "batch.kubernetes.io/controller-uid": "job-uid",
    "batch.kubernetes.io/job-name": current.metadata.name,
  });
  Object.assign(current.spec.template.spec, {
    dnsPolicy: "ClusterFirst",
    schedulerName: "default-scheduler",
    terminationGracePeriodSeconds: 30,
    enableServiceLinks: true,
  });
  expect(() =>
    assertImageRefreshJob(current, request, "job-uid"),
  ).not.toThrow();
  const changed = structuredClone(current);
  Object.assign(changed.spec.template.spec, { hostNetwork: true });
  expect(() => assertImageRefreshJob(changed, request, "job-uid")).toThrow(
    /pod specification/u,
  );
  const extraPolicy = structuredClone(current);
  Object.assign(extraPolicy.spec, { ttlSecondsAfterFinished: 0 });
  expect(() => assertImageRefreshJob(extraPolicy, request, "job-uid")).toThrow(
    /policy/u,
  );
});

class FakeV1Job {
  constructor(value: Record<string, unknown>) {
    Object.assign(this, value);
  }
  modelType() {
    return "V1Job";
  }
}
class FakeV1ObjectMeta {
  constructor(value: Record<string, unknown>) {
    Object.assign(this, value);
  }
  modelType() {
    return "V1ObjectMeta";
  }
}
class FakeV1JobSpec {
  constructor(value: Record<string, unknown>) {
    Object.assign(this, value);
  }
  modelType() {
    return "V1JobSpec";
  }
}
class FakeV1PodTemplateSpec {
  constructor(value: Record<string, unknown>) {
    Object.assign(this, value);
  }
  modelType() {
    return "V1PodTemplateSpec";
  }
}
class FakeV1PodSpec {
  constructor(value: Record<string, unknown>) {
    Object.assign(this, value);
  }
  modelType() {
    return "V1PodSpec";
  }
}

test("accepts nested Kubernetes client class instances across V1Job and pod specs", () => {
  const plain = job();
  const wrapped = new FakeV1Job({
    ...plain,
    metadata: new FakeV1ObjectMeta(plain.metadata),
    spec: new FakeV1JobSpec({
      ...plain.spec,
      template: new FakeV1PodTemplateSpec({
        metadata: new FakeV1ObjectMeta(plain.spec.template.metadata),
        spec: new FakeV1PodSpec(plain.spec.template.spec),
      }),
    }),
  });
  expect(wrapped.modelType()).toBe("V1Job");
  expect(() =>
    assertImageRefreshJob(wrapped, request, "job-uid"),
  ).not.toThrow();
});

test("accepts default podReplacementPolicy TerminatingOrFailed and rejects Failed", () => {
  const defaultPolicy = job();
  Object.assign(defaultPolicy.spec, {
    podReplacementPolicy: "TerminatingOrFailed",
  });
  expect(() =>
    assertImageRefreshJob(defaultPolicy, request, "job-uid"),
  ).not.toThrow();

  const failedPolicy = job();
  Object.assign(failedPolicy.spec, { podReplacementPolicy: "Failed" });
  expect(() => assertImageRefreshJob(failedPolicy, request, "job-uid")).toThrow(
    /execution policy differs/u,
  );
});

function kueueAdmittedJob() {
  const admitted = job();
  Object.assign(admitted.metadata.labels, {
    "kueue.x-k8s.io/queue-name": "delivery",
  });
  admitted.spec.suspend = false;
  Object.assign(admitted.spec.template.metadata, {
    annotations: {
      "kueue.x-k8s.io/workload": `job-${admitted.metadata.name}-0d6d9`,
    },
    labels: {
      ...admitted.spec.template.metadata.labels,
      "kueue.x-k8s.io/cluster-queue-name": "delivery",
      "kueue.x-k8s.io/local-queue-name": "delivery",
      "kueue.x-k8s.io/podset": "main",
    },
  });
  return admitted;
}

test("accepts Kueue admission pod metadata only when queued and validates every value", () => {
  expect(() =>
    assertImageRefreshJob(kueueAdmittedJob(), request, "job-uid"),
  ).not.toThrow();

  const unqueuedWithAnnotations = job();
  Object.assign(unqueuedWithAnnotations.spec.template.metadata, {
    annotations: {
      "kueue.x-k8s.io/workload": `job-${unqueuedWithAnnotations.metadata.name}-0d6d9`,
    },
  });
  expect(() =>
    assertImageRefreshJob(unqueuedWithAnnotations, request, "job-uid"),
  ).toThrow(/unexpected pod metadata/u);

  const unqueuedWithLabels = job();
  Object.assign(unqueuedWithLabels.spec.template.metadata.labels, {
    "kueue.x-k8s.io/cluster-queue-name": "delivery",
    "kueue.x-k8s.io/local-queue-name": "delivery",
    "kueue.x-k8s.io/podset": "main",
  });
  expect(() =>
    assertImageRefreshJob(unqueuedWithLabels, request, "job-uid"),
  ).toThrow(/unexpected pod metadata/u);

  const extraAnnotation = kueueAdmittedJob();
  Object.assign(extraAnnotation.spec.template.metadata, {
    annotations: {
      "kueue.x-k8s.io/workload": `job-${extraAnnotation.metadata.name}-0d6d9`,
      "example.com/injected": "true",
    },
  });
  expect(() =>
    assertImageRefreshJob(extraAnnotation, request, "job-uid"),
  ).toThrow(/unexpected pod metadata/u);

  const wrongWorkload = kueueAdmittedJob();
  Object.assign(wrongWorkload.spec.template.metadata, {
    annotations: { "kueue.x-k8s.io/workload": "job-other-0d6d9" },
  });
  expect(() =>
    assertImageRefreshJob(wrongWorkload, request, "job-uid"),
  ).toThrow(/pod identity/u);

  const emptySuffixWorkload = kueueAdmittedJob();
  Object.assign(emptySuffixWorkload.spec.template.metadata, {
    annotations: {
      "kueue.x-k8s.io/workload": `job-${emptySuffixWorkload.metadata.name}-`,
    },
  });
  expect(() =>
    assertImageRefreshJob(emptySuffixWorkload, request, "job-uid"),
  ).toThrow(/pod identity/u);

  const emptyClusterQueue = kueueAdmittedJob();
  Object.assign(emptyClusterQueue.spec.template.metadata.labels, {
    "kueue.x-k8s.io/cluster-queue-name": "",
  });
  expect(() =>
    assertImageRefreshJob(emptyClusterQueue, request, "job-uid"),
  ).toThrow(/pod identity/u);

  const wrongLocalQueue = kueueAdmittedJob();
  Object.assign(wrongLocalQueue.spec.template.metadata.labels, {
    "kueue.x-k8s.io/local-queue-name": "other",
  });
  expect(() =>
    assertImageRefreshJob(wrongLocalQueue, request, "job-uid"),
  ).toThrow(/pod identity/u);

  const wrongPodset = kueueAdmittedJob();
  Object.assign(wrongPodset.spec.template.metadata.labels, {
    "kueue.x-k8s.io/podset": "worker",
  });
  expect(() => assertImageRefreshJob(wrongPodset, request, "job-uid")).toThrow(
    /pod identity/u,
  );
});
