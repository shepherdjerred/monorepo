import type { Chart } from "cdk8s";
import type { PostgresqlSpec } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { createHomelabIssuedCertificate } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";

export function provisionSpiloServerTls(
  chart: Chart,
  cluster: string,
  namespace: string,
  serverName: string,
): Pick<PostgresqlSpec, "spiloFsGroup" | "tls"> {
  const secretName = `${cluster}-tls`;
  createHomelabIssuedCertificate(chart, `${cluster}-certificate`, {
    name: cluster,
    namespace,
    secretName,
    commonName: serverName,
    dnsNames: [serverName],
    // Argo waits for the Certificate to be Ready before updating the cluster.
    annotations: { "argocd.argoproj.io/sync-wave": "-1" },
  });

  return {
    // The operator projects TLS files with mode 0640. The postgres group
    // must be able to read them when Patroni starts the database.
    spiloFsGroup: 103,
    tls: {
      secretName,
      certificateFile: "tls.crt",
      privateKeyFile: "tls.key",
    },
  };
}
