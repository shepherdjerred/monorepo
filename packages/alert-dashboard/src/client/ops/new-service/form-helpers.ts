import type { ErrorSummaryItem, RadioOption } from "@shepherdjerred/console-ui";
import {
  MAX_SERVICE_PORT,
  MIN_SERVICE_PORT,
  SERVICE_NAME_PATTERN,
  TAILNET_DOMAIN,
  TAILNET_HOST_PATTERN,
  type ServiceScaffoldDatabase,
  type ServiceScaffoldInput,
  type ServiceScaffoldKind,
  type ServiceScaffoldRuntime,
  type ServiceScaffoldVisibility,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";

export type FormValues = {
  kind: ServiceScaffoldKind;
  runtime: ServiceScaffoldRuntime;
  name: string;
  title: string;
  portText: string;
  host: string;
  database: ServiceScaffoldDatabase;
  visibility: ServiceScaffoldVisibility;
  flags: boolean;
  errors: boolean;
  otel: boolean;
};

export const DEFAULT_FORM_VALUES: FormValues = {
  kind: "console",
  runtime: "bun",
  name: "fleet-notes",
  title: "",
  portText: "7490",
  host: "fleet-notes",
  database: "postgres",
  visibility: "private",
  flags: true,
  errors: true,
  otel: true,
};

export const KIND_OPTIONS: readonly RadioOption[] = [
  {
    value: "module",
    label: "Hub module",
    hint: "Mounts inside Hub with zero new Docker image, chart, or Argo App",
  },
  {
    value: "console",
    label: "Ops console",
    hint: "Tailnet UI on ConsoleShell, tRPC/REST, Flags, Errors, and OTel",
  },
  {
    value: "web",
    label: "Web service",
    hint: "Tailnet HTTP service on FirstPartyWebService (/healthz, /readyz, /metrics)",
  },
  {
    value: "worker",
    label: "Background worker",
    hint: "No ingress; FirstPartyWorker with Temporal bootstrap and Prometheus metrics",
  },
];

export const VISIBILITY_OPTIONS: readonly RadioOption[] = [
  {
    value: "private",
    label: "Private",
    hint: "Pre-provision via pendingPrivateImages & tofu-dockerhub/prod first",
  },
  {
    value: "public",
    label: "Public",
    hint: "Public Docker Hub repository",
  },
];

export function runtimeOptionsForKind(
  kind: ServiceScaffoldKind,
): readonly RadioOption[] {
  return [
    { value: "bun", label: "Bun / TypeScript" },
    {
      value: "rust",
      label: "Rust (Axum 0.8)",
      disabled: kind === "module",
      hint:
        kind === "module"
          ? "Hub modules run inside alert-dashboard (Bun)"
          : "Edition 2024, strict Clippy lints, BuildKit sccache",
    },
  ];
}

export function databaseOptionsForSpec(
  kind: ServiceScaffoldKind,
  runtime: ServiceScaffoldRuntime,
): readonly RadioOption[] {
  return [
    {
      value: "postgres",
      label: "PostgreSQL + Prisma",
      disabled: kind === "console" && runtime === "rust",
      hint: "singleAppDatabase + prismaMigrateInitContainer",
    },
    {
      value: "none",
      label: "No database",
      disabled: kind === "console" && runtime === "bun",
      hint:
        kind === "console" && runtime === "bun"
          ? "Bun consoles require PostgreSQL + Prisma"
          : "Stateless workload",
    },
  ];
}

export function validateNameField(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "Enter a kebab-case service name.";
  if (!SERVICE_NAME_PATTERN.test(trimmed)) {
    return "Use lowercase letters, digits, and hyphens starting with a letter (e.g. fleet-notes).";
  }
  return undefined;
}

export function validateHostField(
  value: string,
  kind: ServiceScaffoldKind,
): string | undefined {
  if (kind !== "web" && kind !== "console") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return `Enter a tailnet hostname label (served at <host>.${TAILNET_DOMAIN}).`;
  }
  if (!TAILNET_HOST_PATTERN.test(trimmed)) {
    return "Use lowercase letters, digits, and hyphens starting with a letter.";
  }
  return undefined;
}

export function validatePortField(
  value: string,
  kind: ServiceScaffoldKind,
): string | undefined {
  if (kind === "module") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return `Enter a listening port between ${String(MIN_SERVICE_PORT)} and ${String(MAX_SERVICE_PORT)}.`;
  }
  if (!/^\d+$/u.test(trimmed)) {
    return "Port must contain digits only.";
  }
  const parsed = Number(trimmed);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_SERVICE_PORT ||
    parsed > MAX_SERVICE_PORT
  ) {
    return `Port must be between ${String(MIN_SERVICE_PORT)} and ${String(MAX_SERVICE_PORT)} so port + 10000 fits in a valid smoke port.`;
  }
  return undefined;
}

export function firstInvalidFieldId(values: FormValues): string | undefined {
  if (validateNameField(values.name) !== undefined) return "new-service-name";
  if (validatePortField(values.portText, values.kind) !== undefined) {
    return "new-service-port";
  }
  if (validateHostField(values.host, values.kind) !== undefined) {
    return "new-service-host";
  }
  return undefined;
}

export function collectSummaryItems(values: FormValues): ErrorSummaryItem[] {
  const items: ErrorSummaryItem[] = [];
  const nameError = validateNameField(values.name);
  if (nameError !== undefined) {
    items.push({
      fieldId: "new-service-name",
      label: "Service name",
      message: nameError,
    });
  }
  const portError = validatePortField(values.portText, values.kind);
  if (portError !== undefined) {
    items.push({
      fieldId: "new-service-port",
      label: "Listening port",
      message: portError,
    });
  }
  const hostError = validateHostField(values.host, values.kind);
  if (hostError !== undefined) {
    items.push({
      fieldId: "new-service-host",
      label: "Tailnet host label",
      message: hostError,
    });
  }
  return items;
}

export function buildScaffoldInput(values: FormValues): ServiceScaffoldInput {
  const name = values.name.trim();
  const title = values.title.trim();
  const host = values.host.trim();
  const portRaw = values.portText.trim();
  const port = /^\d+$/u.test(portRaw) ? Number(portRaw) : undefined;
  if (values.kind === "module") {
    return {
      kind: "module",
      runtime: "bun",
      name,
      ...(title.length === 0 ? {} : { title }),
    };
  }
  return {
    kind: values.kind,
    runtime: values.runtime,
    name,
    ...(title.length === 0 ? {} : { title }),
    ...(port === undefined ? {} : { port }),
    ...(values.kind === "worker" || host.length === 0 ? {} : { host }),
    database: values.database,
    visibility: values.visibility,
    flags: values.flags,
    errors: values.errors,
    otel: values.otel,
  };
}
