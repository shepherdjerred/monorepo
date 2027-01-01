import { describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SCRIPT_PATH = path.resolve(import.meta.dir, "check-trivy-misconfig.ts");

async function runFixtureGate(files: Readonly<Record<string, string>>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "trivy-misconfig-fixture-"));
  try {
    await Promise.all(
      Object.entries(files).map(([name, content]) =>
        Bun.write(path.join(dir, name), content),
      ),
    );
    const proc = Bun.spawnSync(["bun", SCRIPT_PATH, dir], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    return {
      exitCode: proc.exitCode,
      stdout: proc.stdout.toString(),
      stderr: proc.stderr.toString(),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("check-trivy-misconfig", () => {
  test("negative fixture: privileged Kubernetes Deployment fails KSV-0017 and KSV-0014", async () => {
    const run = await runFixtureGate({
      "privileged.k8s.yaml": `apiVersion: apps/v1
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
            readOnlyRootFilesystem: false
          resources:
            requests:
              cpu: 50m
              memory: 64Mi
`,
    });

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(
      "target:KSV-0017:privileged.k8s.yaml:Deployment/priv-demo:app",
    );
    expect(run.stderr).toContain(
      "target:KSV-0014:privileged.k8s.yaml:Deployment/priv-demo:app",
    );
  });

  test("negative fixture: Dockerfile running as root fails DS-0002", async () => {
    const run = await runFixtureGate({
      Dockerfile: `FROM alpine:3.21
USER root
CMD ["sh"]
`,
    });

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("target:DS-0002:Dockerfile");
  });

  test("positive fixture: hardened Deployment passes with zero HIGH/CRITICAL findings", async () => {
    const run = await runFixtureGate({
      "hardened.k8s.yaml": `apiVersion: apps/v1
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
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: app
          image: ghcr.io/example/app:1.2.3
          securityContext:
            runAsNonRoot: true
            runAsUser: 10001
            readOnlyRootFilesystem: true
            allowPrivilegeEscalation: false
            privileged: false
            capabilities:
              drop:
                - ALL
          resources:
            requests:
              cpu: 50m
              memory: 64Mi
            limits:
              cpu: 100m
              memory: 128Mi
`,
    });

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("0 unexpected HIGH/CRITICAL violations");
  });
});
