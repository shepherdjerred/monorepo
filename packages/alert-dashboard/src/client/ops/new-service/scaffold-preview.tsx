import {
  Banner,
  Chip,
  CodeBlock,
  CopyButton,
  DescriptionList,
  Section,
} from "@shepherdjerred/console-ui";
import type { ScaffoldCollision } from "@shepherdjerred/ops-model/service-scaffold/collisions.ts";
import type { ServiceScaffoldPlan } from "@shepherdjerred/ops-model/service-scaffold/index.ts";

function CollisionBanners({
  collisions,
}: {
  readonly collisions: readonly ScaffoldCollision[];
}): React.JSX.Element {
  if (collisions.length === 0) {
    return (
      <Banner severity="ok" label="No collisions">
        Name, tailnet host, listening port, and smoke port are clear of current
        catalog and port registrations.
      </Banner>
    );
  }
  return (
    <>
      {collisions.map((collision) => (
        <Banner
          key={`${collision.code}-${collision.field}-${collision.message}`}
          severity={collision.severity === "error" ? "error" : "warning"}
          label={collision.severity === "error" ? "Collision" : "Port warning"}
        >
          {collision.message}
        </Banner>
      ))}
    </>
  );
}

export function ScaffoldPreview({
  plan,
}: {
  readonly plan: ServiceScaffoldPlan;
}): React.JSX.Element {
  const { defaults } = plan;
  const featureChips: string[] = [];
  if (defaults.flags) featureChips.push("Flags");
  if (defaults.errors) featureChips.push("Errors");
  if (defaults.otel) featureChips.push("OTel");

  return (
    <div className="service-scaffold-preview">
      <CollisionBanners collisions={plan.collisions} />

      <Section title="Run locally">
        <div className="service-scaffold-command-row">
          <div className="service-scaffold-command-head">
            <strong>Prepare command</strong>
            <CopyButton
              text={plan.command}
              label="Copy scaffold command"
              variant="text"
            />
          </div>
          <CodeBlock
            code={plan.command}
            label="Toolkit service new command"
            wrap
          />
          {plan.activateCommand === null ? null : (
            <>
              <div className="service-scaffold-command-head">
                <strong>Activate command (after first image publishes)</strong>
                <CopyButton
                  text={plan.activateCommand}
                  label="Copy activate command"
                  variant="text"
                />
              </div>
              <CodeBlock
                code={plan.activateCommand}
                label="Toolkit service activate command"
                wrap
              />
            </>
          )}
        </div>
      </Section>

      <Section title="Effective defaults">
        <DescriptionList
          items={[
            { label: "Kind", value: defaults.kind },
            { label: "Runtime", value: defaults.runtime },
            { label: "Database", value: defaults.database },
            {
              label: "Tailnet FQDN",
              value: defaults.tailnetFqdn ?? "Shared Hub origin",
              mono: defaults.tailnetFqdn !== null,
            },
            {
              label: "Ports",
              value:
                defaults.port === null
                  ? "Shared Hub port"
                  : `${String(defaults.port)} (smoke ${String(defaults.smokePort)})`,
              mono: defaults.port !== null,
            },
            {
              label: "OCI image",
              value: defaults.imageRef ?? "None (in-Hub module)",
              mono: defaults.imageRef !== null,
            },
            {
              label: "Visibility",
              value: defaults.kind === "module" ? "N/A" : defaults.visibility,
            },
            {
              label: "Flag deployment",
              value: defaults.flagDeployment ?? "Disabled",
              mono: defaults.flagDeployment !== null,
            },
            {
              label: "Activation gate",
              value: defaults.activationGate ?? "None",
              mono: defaults.activationGate !== null,
            },
          ]}
        />
        {featureChips.length === 0 ? null : (
          <div className="service-scaffold-chips">
            {featureChips.map((label) => (
              <Chip key={label}>{label}</Chip>
            ))}
          </div>
        )}
      </Section>

      <Section title="Prerequisites">
        {plan.prerequisites.map((prereq) => (
          <Banner
            key={prereq.id}
            severity={
              prereq.status === "required"
                ? "warning"
                : prereq.status === "satisfied"
                  ? "ok"
                  : "info"
            }
            label={prereq.title}
          >
            {prereq.detail}
          </Banner>
        ))}
      </Section>

      <ScaffoldFileList
        title={`Files to create (${String(plan.filesToCreate.length)})`}
        files={plan.filesToCreate}
      />
      <ScaffoldFileList
        title={`Files to patch (${String(plan.filesToPatch.length)})`}
        files={plan.filesToPatch}
      />
    </div>
  );
}

function ScaffoldFileList({
  title,
  files,
}: {
  readonly title: string;
  readonly files: readonly {
    readonly path: string;
    readonly purpose: string;
  }[];
}): React.JSX.Element {
  return (
    <Section title={title}>
      <ul className="service-scaffold-file-list">
        {files.map((file) => (
          <li key={file.path} className="service-scaffold-file-item">
            <span className="service-scaffold-file-path">{file.path}</span>
            <span className="service-scaffold-file-purpose">
              {file.purpose}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
