import { afterEach, describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SCRIPT_PATH = path.resolve(import.meta.dir, "check-kube-linter.ts");
const temporaryDirectories: string[] = [];

async function writeFixtureManifest(
  name: string,
  yaml: string,
): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kube-linter-fixture-"));
  temporaryDirectories.push(dir);
  const manifestPath = path.join(dir, name);
  await Bun.write(manifestPath, yaml);
  return manifestPath;
}

function runGate(manifestPath: string) {
  const result = Bun.spawnSync(["bun", SCRIPT_PATH, manifestPath], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("check-kube-linter", () => {
  test("negative fixture: missing CPU request fails unset-cpu-requirements", async () => {
    const manifest = await writeFixtureManifest(
      "missing-cpu.k8s.yaml",
      `apiVersion: apps/v1
kind: Deployment
metadata:
  name: missing-cpu
  namespace: demo
spec:
  replicas: 1
  selector:
    matchLabels:
      app: missing-cpu
  template:
    metadata:
      labels:
        app: missing-cpu
    spec:
      containers:
        - name: app
          image: ghcr.io/example/app:1.2.3
          securityContext:
            runAsNonRoot: true
            runAsUser: 1000
            readOnlyRootFilesystem: true
            allowPrivilegeEscalation: false
          resources:
            requests:
              memory: 64Mi
`,
    );

    const run = runGate(manifest);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(
      "unset-cpu-requirements:demo/Deployment/missing-cpu:app",
    );
  });

  test("negative fixture: privileged container fails privileged-container and privilege-escalation-container", async () => {
    const manifest = await writeFixtureManifest(
      "privileged.k8s.yaml",
      `apiVersion: apps/v1
kind: Deployment
metadata:
  name: priv-demo
  namespace: demo
spec:
  replicas: 1
  selector:
    matchLabels:
      app: priv-demo
  template:
    metadata:
      labels:
        app: priv-demo
    spec:
      containers:
        - name: app
          image: ghcr.io/example/app:1.2.3
          securityContext:
            privileged: true
            runAsNonRoot: true
            runAsUser: 1000
            readOnlyRootFilesystem: true
          resources:
            requests:
              cpu: 50m
              memory: 64Mi
`,
    );

    const run = runGate(manifest);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(
      "privileged-container:demo/Deployment/priv-demo:app",
    );
    expect(run.stderr).toContain(
      "privilege-escalation-container:demo/Deployment/priv-demo:app",
    );
  });

  test("positive fixture: hardened Deployment passes with zero findings", async () => {
    const manifest = await writeFixtureManifest(
      "hardened.k8s.yaml",
      `apiVersion: apps/v1
kind: Deployment
metadata:
  name: hardened-demo
  namespace: demo
spec:
  replicas: 1
  selector:
    matchLabels:
      app: hardened-demo
  template:
    metadata:
      labels:
        app: hardened-demo
    spec:
      containers:
        - name: app
          image: ghcr.io/example/app:1.2.3
          ports:
            - name: http
              containerPort: 8080
          readinessProbe:
            httpGet:
              path: /healthz
              port: 8080
          securityContext:
            runAsNonRoot: true
            runAsUser: 1000
            readOnlyRootFilesystem: true
            allowPrivilegeEscalation: false
            capabilities:
              drop:
                - ALL
          resources:
            requests:
              cpu: 50m
              memory: 64Mi
`,
    );

    const run = runGate(manifest);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("0 unexpected violations");
  });
});
