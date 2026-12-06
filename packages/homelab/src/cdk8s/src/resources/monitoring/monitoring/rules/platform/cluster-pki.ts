import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * The cluster PKI (`platform/cluster-pki.ts`): a root generation is rotated
 * by a reviewed change, so the alert gives a year's notice; the issuing
 * intermediate renews itself, so its alert means cert-manager failed to.
 */
export function getClusterPkiRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "cluster-pki",
      rules: [
        {
          alert: "HomelabRootCaRotationDue",
          annotations: {
            summary: "A homelab root CA generation expires within a year",
            description: escapePrometheusTemplate(
              "Root CA {{ $labels.name }} expires in {{ $value | humanizeDuration }}. Add the next generation to HOMELAB_ROOT_CA_GENERATIONS and follow the wiki how-to Rotate the homelab root CA.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            'certmanager_certificate_expiration_timestamp_seconds{exported_namespace="cert-manager",name=~"homelab-root-ca-.+"} - time() < 365 * 86400',
          ),
          for: "1h",
          labels: { severity: "warning" },
        },
        {
          alert: "HomelabIssuingCaNotRenewing",
          annotations: {
            summary: "The homelab issuing CA did not renew on schedule",
            description: escapePrometheusTemplate(
              "homelab-issuing-ca expires in {{ $value | humanizeDuration }} although it renews with 122 days left. Check the Certificate and its CertificateRequests in the cert-manager namespace.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            'certmanager_certificate_expiration_timestamp_seconds{exported_namespace="cert-manager",name="homelab-issuing-ca"} - time() < 90 * 86400',
          ),
          for: "1h",
          labels: { severity: "warning" },
        },
        {
          alert: "HomelabPkiCertificateNotReady",
          annotations: {
            summary: "A homelab CA certificate is not Ready",
            description: escapePrometheusTemplate(
              "cert-manager reports {{ $labels.exported_namespace }}/{{ $labels.name }} not Ready, so leaves it signs cannot be issued or renewed. Describe the Certificate and its latest CertificateRequest.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            'certmanager_certificate_ready_status{exported_namespace="cert-manager",name=~"homelab-.+",condition="True"} == 0',
          ),
          for: "30m",
          labels: { severity: "warning" },
        },
      ],
    },
  ];
}
