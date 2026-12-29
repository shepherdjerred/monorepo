import { describe, expect, test } from "vitest";
import { z } from "zod";
import { useSynthesizedApp } from "#src/testing.ts";

const ConfigurationSchema = z.looseObject({
  data: z.record(z.string(), z.record(z.string(), z.unknown())),
  locals: z.record(z.string(), z.string()),
  variable: z.record(z.string(), z.unknown()),
  resource: z.record(z.string(), z.record(z.string(), z.unknown())),
  output: z.record(z.string(), z.unknown()),
  import: z.array(z.unknown()).optional(),
  moved: z.array(z.unknown()).optional(),
  removed: z.array(z.unknown()).optional(),
  terraform: z.looseObject({
    required_version: z.string(),
    required_providers: z.record(
      z.string(),
      z.object({ source: z.string(), version: z.string() }),
    ),
    encryption: z.unknown(),
  }),
});

const readStack = useSynthesizedApp();
const google = () => readStack("google", ConfigurationSchema);

const WORKLOADS = "${var.google_workloads}";
const WEB_INSIGHTS = "${local.web_insights_instances}";

describe("google", () => {
  test("keeps the addresses of its state", () => {
    const { resource, data, variable, output } = google();
    expect(
      Object.entries(resource).flatMap(([type, byName]) =>
        Object.keys(byName).map((name) => `${type}.${name}`),
      ),
    ).toEqual([
      "google_apikeys_key.gemini",
      "google_apikeys_key.web_insights",
      "google_bigquery_dataset.billing_export",
      "google_bigquery_dataset_iam_member.billing_export_read",
      "google_billing_budget.workload",
      "google_cloud_quotas_quota_preference.gemini",
      "google_project.web_insights",
      "google_project.workload",
      "google_project_iam_member.billing_export_query",
      "google_project_service.billing_export_api",
      "google_project_service.web_insights",
      "google_project_service.workload",
      "google_service_account.billing_export_reader",
      "google_service_account.gemini_key",
      "google_service_account.gsc_reader",
      "google_service_account_key.billing_export_reader_key",
      "google_service_account_key.gsc_reader",
      "onepassword_item.billing_export_reader_item",
      "onepassword_item.gemini",
      "onepassword_item.web_insights",
    ]);
    expect(data).toEqual({
      google_billing_account: {
        llm: { billing_account: "${var.google_billing_account_id}" },
      },
    });
    expect(Object.keys(variable).toSorted()).toEqual([
      "google_billing_account_id",
      "google_quota_project_id",
      "google_web_insights",
      "google_workloads",
      "tofu_state_encryption_passphrase",
    ]);
    expect(Object.keys(output).toSorted()).toEqual([
      "billing_export_dataset",
      "google_gemini_spend_caps",
      "google_web_insights_service_account_email",
    ]);
    expect(output["google_web_insights_service_account_email"]).toMatchObject({
      value: '${try(google_service_account.gsc_reader["default"].email, null)}',
    });
  });

  test("declares no import block and retires birmel-prod without destroying the project", () => {
    const configuration = google();
    expect(configuration.import).toBeUndefined();
    expect(configuration.moved).toEqual([
      {
        from: 'google_project.workload["birmel-prod"]',
        to: "google_project.retired_birmel_prod",
      },
    ]);
    expect(configuration.removed).toEqual([
      {
        from: "google_project.retired_birmel_prod",
        lifecycle: { destroy: false },
      },
    ]);
  });

  test("keys each resource by the map its instances were created from", () => {
    const { resource, locals } = google();
    for (const address of [
      ["google_project", "workload"],
      ["google_service_account", "gemini_key"],
      ["google_billing_budget", "workload"],
      ["google_apikeys_key", "gemini"],
      ["onepassword_item", "gemini"],
    ] as const) {
      expect(
        resource[address[0]]?.[address[1]],
        address.join("."),
      ).toMatchObject({ for_each: WORKLOADS });
    }
    expect(resource["google_project_service"]?.["workload"]).toMatchObject({
      for_each: "${local.workload_services}",
      project: "${google_project.workload[each.value.workload].project_id}",
      service: "${each.value.service}",
    });
    expect(
      resource["google_cloud_quotas_quota_preference"]?.["gemini"],
    ).toMatchObject({
      for_each: "${local.gemini_quota_limits}",
      quota_id: "${each.value.quota_id}",
      dimensions: { model: "${each.value.model}" },
    });
    // Composite instance keys: `<workload>/<service>` and
    // `<workload>/<model>/<day|minute>`.
    expect(locals["workload_services"]).toContain(
      '"${pair[0]}/${pair[1]}" => { workload = pair[0], service = pair[1] }',
    );
    expect(locals["gemini_quota_limits"]).toContain(
      '"${workload}/${model}/day" = {',
    );
    expect(locals["gemini_quota_limits"]).toContain(
      '"${workload}/${model}/minute" = {',
    );
    expect(locals["project_services"]).toBe(
      '${toset(["apikeys.googleapis.com","cloudquotas.googleapis.com","generativelanguage.googleapis.com","monitoring.googleapis.com"])}',
    );
  });

  test("keeps project deletion protection, key rotation order and API ordering", () => {
    const { resource } = google();
    expect(resource["google_project"]?.["workload"]).toMatchObject({
      deletion_policy: "PREVENT",
    });
    expect(resource["google_apikeys_key"]?.["gemini"]).toMatchObject({
      name: "gemini-${each.key}-r${each.value.gemini_key_revision}",
      lifecycle: { create_before_destroy: true },
      depends_on: ["google_project_service.workload"],
      restrictions: {
        api_targets: [{ service: "generativelanguage.googleapis.com" }],
      },
    });
    for (const address of [
      ["google_service_account", "gemini_key"],
      ["google_cloud_quotas_quota_preference", "gemini"],
    ] as const) {
      expect(
        resource[address[0]]?.[address[1]],
        address.join("."),
      ).toMatchObject({ depends_on: ["google_project_service.workload"] });
    }
    expect(resource["google_billing_budget"]?.["workload"]).toMatchObject({
      budget_filter: {
        calendar_period: "MONTH",
        credit_types_treatment: "EXCLUDE_ALL_CREDITS",
        projects: ["projects/${google_project.workload[each.key].number}"],
        services: ["services/AEFD-7695-64FA"],
      },
      amount: {
        specified_amount: {
          currency_code: "USD",
          units:
            '${split(".", format("%.9f", each.value.ai_studio_spend_cap_usd))[0]}',
          nanos:
            '${tonumber(split(".", format("%.9f", each.value.ai_studio_spend_cap_usd))[1])}',
        },
      },
      threshold_rules: [
        { threshold_percent: 0.5 },
        { threshold_percent: 0.8 },
        { threshold_percent: 1 },
        { threshold_percent: 1, spend_basis: "FORECASTED_SPEND" },
      ],
    });
  });

  test("hands each key off as a concealed field of the workload's item", () => {
    const { resource } = google();
    expect(resource["onepassword_item"]?.["gemini"]).toEqual({
      for_each: WORKLOADS,
      vault: "v64ocnykdqju4ui6j6pua56xw4",
      title: "${each.value.onepassword_item_title}",
      category: "secure_note",
      section: [
        {
          label: "credentials",
          field: [
            {
              label: "GEMINI_API_KEY",
              type: "CONCEALED",
              value: "${google_apikeys_key.gemini[each.key].key_string}",
            },
          ],
        },
      ],
    });
  });

  test("keeps the provider constraints its lock file records, and encrypts state", () => {
    const { terraform } = google();
    expect(terraform.required_version).toBe(">= 1.9.0");
    expect(terraform.required_providers).toEqual({
      google: { source: "hashicorp/google", version: "~> 8.4" },
      onepassword: { source: "1password/onepassword", version: "~> 3.0" },
    });
    expect(terraform.encryption).toMatchObject({
      key_provider: { pbkdf2: { state: {} } },
      state: { method: "method.aes_gcm.encrypted", enforced: true },
      plan: { method: "method.aes_gcm.encrypted", enforced: true },
    });
  });
});

test("limits the billing reader to running jobs and reading the export dataset", () => {
  const { resource } = google();
  const member =
    "serviceAccount:${google_service_account.billing_export_reader.email}";
  expect(
    resource["google_project_iam_member"]?.["billing_export_query"],
  ).toMatchObject({
    role: "roles/bigquery.jobUser",
    member,
  });
  expect(
    resource["google_bigquery_dataset_iam_member"]?.["billing_export_read"],
  ).toMatchObject({
    role: "roles/bigquery.dataViewer",
    member,
    dataset_id: "${google_bigquery_dataset.billing_export.dataset_id}",
  });
  expect(
    resource["onepassword_item"]?.["billing_export_reader_item"],
  ).toMatchObject({
    section: [
      {
        label: "credentials",
        field: [
          {
            label: "GOOGLE_LLM_BILLING_SERVICE_ACCOUNT_JSON",
            type: "CONCEALED",
            value:
              "${base64decode(google_service_account_key.billing_export_reader_key.private_key)}",
          },
        ],
      },
    ],
  });
});

describe("google web insights", () => {
  test("keys every Web Insights resource off the optional singleton map", () => {
    const { resource, locals } = google();
    expect(locals["web_insights_instances"]).toBe(
      "${var.google_web_insights == null ? {} : { default = var.google_web_insights }}",
    );
    expect(locals["web_insights_services"]).toBe(
      '${toset(["apikeys.googleapis.com","chromeuxreport.googleapis.com","iam.googleapis.com","pagespeedonline.googleapis.com","searchconsole.googleapis.com"])}',
    );
    expect(locals["web_insights_project_services"]).toContain(
      '"${pair[0]}/${pair[1]}" => { instance = pair[0], service = pair[1] }',
    );
    for (const address of [
      ["google_project", "web_insights"],
      ["google_service_account", "gsc_reader"],
      ["google_service_account_key", "gsc_reader"],
      ["google_apikeys_key", "web_insights"],
      ["onepassword_item", "web_insights"],
    ] as const) {
      expect(
        resource[address[0]]?.[address[1]],
        address.join("."),
      ).toMatchObject({ for_each: WEB_INSIGHTS });
    }
    expect(resource["google_project_service"]?.["web_insights"]).toMatchObject({
      for_each: "${local.web_insights_project_services}",
      project: "${google_project.web_insights[each.value.instance].project_id}",
      service: "${each.value.service}",
      disable_on_destroy: false,
    });
  });

  test("protects the project, restricts the API key, and writes both credentials to 1Password", () => {
    const { resource } = google();
    expect(resource["google_project"]?.["web_insights"]).toMatchObject({
      billing_account: "${var.google_billing_account_id}",
      deletion_policy: "PREVENT",
      name: "${each.value.display_name}",
      project_id: "${each.value.project_id}",
    });
    expect(resource["google_apikeys_key"]?.["web_insights"]).toMatchObject({
      project: "${google_project.web_insights[each.key].project_id}",
      name: "web-insights-r${each.value.api_key_revision}",
      display_name:
        "Toolkit Web Insights API key (revision ${each.value.api_key_revision})",
      lifecycle: { create_before_destroy: true },
      depends_on: ["google_project_service.web_insights"],
      restrictions: {
        api_targets: [
          { service: "pagespeedonline.googleapis.com" },
          { service: "chromeuxreport.googleapis.com" },
        ],
      },
    });
    expect(resource["google_service_account"]?.["gsc_reader"]).toMatchObject({
      account_id: "gsc-reader",
      display_name: "Toolkit Google Search Console read-only reader",
      project: "${google_project.web_insights[each.key].project_id}",
      depends_on: ["google_project_service.web_insights"],
    });
    expect(
      resource["google_service_account_key"]?.["gsc_reader"],
    ).toMatchObject({
      service_account_id: "${google_service_account.gsc_reader[each.key].name}",
      keepers: {
        revision: "${tostring(each.value.service_account_key_revision)}",
      },
    });
    expect(resource["onepassword_item"]?.["web_insights"]).toEqual({
      for_each: WEB_INSIGHTS,
      vault: "v64ocnykdqju4ui6j6pua56xw4",
      title: "${each.value.onepassword_item_title}",
      category: "secure_note",
      section: [
        {
          label: "credentials",
          field: [
            {
              label: "GSC_SERVICE_ACCOUNT_JSON",
              type: "CONCEALED",
              value:
                "${base64decode(google_service_account_key.gsc_reader[each.key].private_key)}",
            },
            {
              label: "GOOGLE_WEB_INSIGHTS_API_KEY",
              type: "CONCEALED",
              value: "${google_apikeys_key.web_insights[each.key].key_string}",
            },
          ],
        },
      ],
    });
  });
});
