import { beforeEach, describe, expect, test } from "vitest";
import { PQ_PROBE_ENDPOINTS } from "#config/pq-probe-endpoints.ts";
import { register } from "#observability/metrics.ts";
import {
  isPostQuantumGroup,
  type NodeProbeOutput,
  type PqProbeEndpoint,
} from "#shared/pq-probe/types.ts";
import {
  probeEndpoints,
  recordPqProbeMetrics,
  resultFor,
  type NodeProbeRunner,
} from "./activities.ts";

const expectedPostQuantum: PqProbeEndpoint = {
  id: "edge",
  host: "edge.example",
  port: 443,
  protocol: "tls",
  expectation: "post-quantum",
};
const expectedClassical: PqProbeEndpoint = {
  id: "vendor",
  host: "vendor.example",
  port: 443,
  protocol: "tls",
  expectation: "classical",
  reason: "vendor",
};

const hybrid: NodeProbeOutput = {
  ok: true,
  protocol: "TLSv1.3",
  group: "X25519MLKEM768",
};
const classical: NodeProbeOutput = {
  ok: true,
  protocol: "TLSv1.3",
  group: "X25519",
};
const refused: NodeProbeOutput = { ok: false, error: "ECONNREFUSED" };
const cannotRun: NodeProbeRunner = () =>
  Promise.reject(new Error("spawn node ENOENT"));

async function exposition(): Promise<string[]> {
  const text = await register.metrics();
  return text.split("\n").filter((line) => line.startsWith("pq_probe_"));
}

describe("isPostQuantumGroup", () => {
  test.each([
    ["X25519MLKEM768", true],
    ["SecP256r1MLKEM768", true],
    ["SecP384r1MLKEM1024", true],
    ["X25519Kyber768Draft00", true],
    ["X25519", false],
    ["prime256v1", false],
    ["secp384r1", false],
  ])("%s -> %s", (group, expected) => {
    expect(isPostQuantumGroup(group)).toBe(expected);
  });
});

describe("resultFor", () => {
  test("a hybrid group meets a post-quantum expectation", () => {
    expect(resultFor(expectedPostQuantum, hybrid)).toMatchObject({
      group: "X25519MLKEM768",
      postQuantum: true,
      regression: false,
    });
  });

  test("a classical group regresses a post-quantum expectation", () => {
    expect(resultFor(expectedPostQuantum, classical)).toMatchObject({
      group: "X25519",
      postQuantum: false,
      regression: true,
    });
  });

  test("a failed probe regresses a post-quantum expectation", () => {
    expect(resultFor(expectedPostQuantum, refused)).toMatchObject({
      group: undefined,
      postQuantum: false,
      error: "ECONNREFUSED",
      regression: true,
    });
  });

  test("a classical expectation is recorded without regressing", () => {
    expect(resultFor(expectedClassical, classical).regression).toBe(false);
    expect(resultFor(expectedClassical, refused).regression).toBe(false);
  });
});

describe("probeEndpoints", () => {
  test("keeps endpoint order and names the regressions", async () => {
    const outputs: Record<string, NodeProbeOutput> = {
      edge: classical,
      vendor: classical,
    };
    const probe: NodeProbeRunner = async (endpoint) => {
      await Promise.resolve();
      const output = outputs[endpoint.id];
      if (output === undefined) throw new Error("unexpected endpoint");
      return output;
    };
    const report = await probeEndpoints(
      [expectedClassical, expectedPostQuantum],
      probe,
    );
    expect(report.results.map((result) => result.id)).toEqual([
      "vendor",
      "edge",
    ]);
    expect(report.regressions).toEqual(["edge"]);
  });

  test("a probe that cannot run fails the whole run", async () => {
    await expect(
      probeEndpoints([expectedPostQuantum], cannotRun),
    ).rejects.toThrow("spawn node ENOENT");
  });

  test("probes more endpoints than the concurrency limit", async () => {
    const endpoints = Array.from(
      { length: 20 },
      (_, index): PqProbeEndpoint => ({
        ...expectedPostQuantum,
        id: `edge-${String(index)}`,
      }),
    );
    let running = 0;
    let peak = 0;
    const probe: NodeProbeRunner = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return hybrid;
    };
    const report = await probeEndpoints(endpoints, probe);
    expect(report.results).toHaveLength(20);
    expect(peak).toBeLessThanOrEqual(6);
  });
});

describe("recordPqProbeMetrics", () => {
  beforeEach(() => {
    register.resetMetrics();
  });

  test("publishes one consistent series set per endpoint", async () => {
    const report = await probeEndpoints(
      [expectedPostQuantum, expectedClassical],
      (endpoint) =>
        Promise.resolve(endpoint.id === "edge" ? refused : classical),
    );
    recordPqProbeMetrics(report, 1_700_000_000);
    const lines = await exposition();
    const labels = `component="temporal-worker"`;
    expect(lines).toContain(
      `pq_probe_expected_post_quantum{probe_endpoint="edge",${labels}} 1`,
    );
    expect(lines).toContain(
      `pq_probe_success{probe_endpoint="edge",${labels}} 0`,
    );
    expect(lines).toContain(
      `pq_probe_post_quantum{probe_endpoint="edge",${labels}} 0`,
    );
    expect(lines).toContain(
      `pq_probe_expected_post_quantum{probe_endpoint="vendor",${labels}} 0`,
    );
    expect(lines).toContain(
      `pq_probe_success{probe_endpoint="vendor",${labels}} 1`,
    );
    expect(lines).toContain(
      `pq_probe_negotiated_group_info{probe_endpoint="vendor",group="X25519",${labels}} 1`,
    );
    expect(
      lines.some((line) => line.includes('probe_endpoint="edge",group=')),
    ).toBe(false);
    expect(lines).toContain(
      `pq_probe_last_run_timestamp_seconds{probe_endpoint="edge",${labels}} 1700000000`,
    );
  });

  test("a later run replaces the previous group instead of accumulating it", async () => {
    recordPqProbeMetrics(
      await probeEndpoints([expectedPostQuantum], () =>
        Promise.resolve(hybrid),
      ),
      1,
    );
    recordPqProbeMetrics(
      await probeEndpoints([expectedPostQuantum], () =>
        Promise.resolve(classical),
      ),
      2,
    );
    const lines = await exposition();
    const groups = lines.filter((line) =>
      line.startsWith("pq_probe_negotiated_group_info"),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]).toContain('group="X25519"');
  });
});

describe("PQ_PROBE_ENDPOINTS", () => {
  test("covers every audited post-quantum surface and both classical ones", () => {
    const byId = new Map(
      PQ_PROBE_ENDPOINTS.map((endpoint) => [endpoint.id, endpoint]),
    );
    const postQuantum = PQ_PROBE_ENDPOINTS.filter(
      (endpoint) => endpoint.expectation === "post-quantum",
    );
    // Ten public zone apexes plus arcade, kube-apiserver, two Talos APIs, mail.
    expect(postQuantum).toHaveLength(15);
    expect(byId.get("sjer.red")).toMatchObject({ host: "sjer.red", port: 443 });
    expect(byId.get("kube-apiserver-torvalds")).toMatchObject({ port: 6443 });
    expect(byId.get("talos-api-liskov")).toMatchObject({ port: 50_000 });
    expect(byId.get("mail-smtp")).toMatchObject({
      protocol: "smtp-starttls",
      port: 25,
    });
    expect(byId.get("spilo-postgresql-artifacts")).toMatchObject({
      expectation: "classical",
      protocol: "postgres-sslrequest",
    });
    expect(byId.get("backblaze-b2")?.expectation).toBe("classical");
    expect(new Set(byId.keys()).size).toBe(PQ_PROBE_ENDPOINTS.length);
  });
});
