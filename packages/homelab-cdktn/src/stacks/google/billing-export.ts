import { GoogleProvider } from "#generated/providers/google/provider/index.ts";
import type { Construct } from "constructs";
import { TerraformOutput } from "cdktn";
import { BigqueryDataset } from "#generated/providers/google/bigquery-dataset/index.ts";
import { BigqueryDatasetIamMember } from "#generated/providers/google/bigquery-dataset-iam-member/index.ts";
import { ProjectIamMember } from "#generated/providers/google/project-iam-member/index.ts";
import { ProjectService } from "#generated/providers/google/project-service/index.ts";
import { ServiceAccount } from "#generated/providers/google/service-account/index.ts";
import { ServiceAccountKey } from "#generated/providers/google/service-account-key/index.ts";
import { onePasswordWrite } from "#src/onepassword.ts";
import { googleBillingExport } from "homelab/src/platform-model.ts";

export function createGoogleBillingExport(
  scope: Construct,
  project: string,
): void {
  const { reader: credential, field } = googleBillingExport();
  new GoogleProvider(scope, "google", {
    billingProject: project,
    userProjectOverride: true,
  });
  const api = new ProjectService(scope, "billing_export_api", {
    project,
    service: "bigquery.googleapis.com",
    disableOnDestroy: false,
  });
  const dataset = new BigqueryDataset(scope, "billing_export", {
    project,
    datasetId: "llm_cloud_billing",
    description: "Standard Cloud Billing export for LLM billing reconciliation",
    location: "US",
    lifecycle: { preventDestroy: true },
    dependsOn: [api],
  });
  const reader = new ServiceAccount(scope, "billing_export_reader", {
    project,
    accountId: "llm-billing-reader",
    displayName: "Read-only LLM Cloud Billing export reader",
  });
  const member = `serviceAccount:${reader.email}`;
  new ProjectIamMember(scope, "billing_export_query", {
    project,
    role: "roles/bigquery.jobUser",
    member,
    dependsOn: [api],
  });
  new BigqueryDatasetIamMember(scope, "billing_export_read", {
    project,
    datasetId: dataset.datasetId,
    role: "roles/bigquery.dataViewer",
    member,
  });
  new ServiceAccountKey(scope, "billing_export_reader_key", {
    serviceAccountId: reader.name,
  });
  onePasswordWrite(scope, "billing_export_reader_item", {
    title: credential.itemTitle,
    category: "secure_note",
    section: "credentials",
    fields: {
      [field]:
        "${base64decode(google_service_account_key.billing_export_reader_key.private_key)}",
    },
  });
  new TerraformOutput(scope, "billing_export_dataset", {
    description:
      "Select this dataset for the standard Cloud Billing export in Google Cloud Console",
    value: `${project}.${dataset.datasetId}`,
  });
}
