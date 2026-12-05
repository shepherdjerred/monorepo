import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { z } from "zod";
import {
  Button,
  Field,
  IconButton,
  Section,
  Select,
  State,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { SiteFilterField } from "#client/components/filters.tsx";
import { FunnelViz } from "#client/components/visuals.tsx";
import {
  ExploreQueryError,
  ExploreStaleBanner,
  type ExplorePanelProps,
} from "#client/pages/explore-shared.tsx";
import { useTRPC } from "#client/trpc.ts";

const WindowUnitSchema = z.enum(["minutes", "hours", "days"]);
type WindowUnit = z.infer<typeof WindowUnitSchema>;

const EntityKeySchema = z.enum(["person", "distinct_id", "guild"]);
type EntityKey = z.infer<typeof EntityKeySchema>;

const UNIT_OPTIONS: readonly PickerOption[] = [
  { value: "minutes", label: "Minutes" },
  { value: "hours", label: "Hours" },
  { value: "days", label: "Days" },
];

const ENTITY_OPTIONS: readonly PickerOption[] = [
  { value: "person", label: "Person" },
  { value: "distinct_id", label: "Distinct ID" },
  { value: "guild", label: "Guild" },
];

const MAX_STEPS = 5;
const MIN_STEPS = 2;

function toWindowMinutes(value: number, unit: WindowUnit): number {
  const safe = Math.max(1, Math.round(value));
  const raw =
    unit === "minutes" ? safe : unit === "hours" ? safe * 60 : safe * 60 * 24;
  return Math.min(60 * 24 * 30, Math.max(1, raw));
}

export function ExploreFunnelPanel({
  days,
  siteKey,
  eventOptions,
  siteOptions,
  onSiteChange,
}: ExplorePanelProps): React.JSX.Element {
  const trpc = useTRPC();
  const [steps, setSteps] = useState<string[]>([
    "$pageview",
    "get_started_click",
    "guild_installed",
  ]);
  const [windowValue, setWindowValue] = useState<string>("14");
  const [windowUnit, setWindowUnit] = useState<WindowUnit>("days");
  const [entityKey, setEntityKey] = useState<EntityKey>("person");

  const parsedWindow = Number.parseInt(windowValue, 10);
  const windowMinutes = toWindowMinutes(
    Number.isFinite(parsedWindow) ? parsedWindow : 14,
    windowUnit,
  );

  const query = useQuery(
    trpc.funnel.queryOptions({
      days,
      siteKey,
      stage: "prod",
      entityKey,
      windowMinutes,
      filters: [],
      steps: steps.map((event, index) => ({
        event,
        label: `Step ${String(index + 1)}: ${event}`,
        filters: [],
      })),
    }),
  );

  const updateStep = (index: number, nextEvent: string): void => {
    setSteps((prev) =>
      prev.map((item, idx) => (idx === index ? nextEvent : item)),
    );
  };

  const addStep = (): void => {
    if (steps.length >= MAX_STEPS) return;
    const fallback = eventOptions[0]?.value ?? "$pageview";
    setSteps((prev) => [...prev, fallback]);
  };

  const removeStep = (index: number): void => {
    if (steps.length <= MIN_STEPS) return;
    setSteps((prev) => prev.filter((_, idx) => idx !== index));
  };

  return (
    <>
      <div className="an-toolbar-grid">
        <SiteFilterField
          siteKey={siteKey}
          options={siteOptions}
          onSiteChange={onSiteChange}
        />
        <Field label="Entity">
          {({ id }) => (
            <Select
              id={id}
              label="Entity"
              value={entityKey}
              options={ENTITY_OPTIONS}
              onValueChange={(next) => {
                const parsed = EntityKeySchema.safeParse(next);
                if (parsed.success) setEntityKey(parsed.data);
              }}
            />
          )}
        </Field>
        <Field label="Conversion window">
          {(control) => (
            <input
              {...control}
              type="number"
              min={1}
              max={30 * 24 * 60}
              value={windowValue}
              onChange={(event) => {
                setWindowValue(event.currentTarget.value);
              }}
            />
          )}
        </Field>
        <Field label="Window unit">
          {({ id }) => (
            <Select
              id={id}
              label="Window unit"
              value={windowUnit}
              options={UNIT_OPTIONS}
              onValueChange={(next) => {
                const parsed = WindowUnitSchema.safeParse(next);
                if (parsed.success) setWindowUnit(parsed.data);
              }}
            />
          )}
        </Field>
      </div>

      <div className="an-step-list">
        {steps.map((stepEvent, index) => (
          <div key={`${String(index)}-${stepEvent}`} className="an-step-row">
            <span className="an-funnel-step-idx">{index + 1}</span>
            <Select
              label={`Funnel step ${String(index + 1)}`}
              value={stepEvent}
              options={eventOptions}
              onValueChange={(next) => {
                updateStep(index, next);
              }}
            />
            {steps.length > MIN_STEPS ? (
              <IconButton
                icon={Trash2Icon}
                label={`Remove step ${String(index + 1)}`}
                onClick={() => {
                  removeStep(index);
                }}
              />
            ) : null}
          </div>
        ))}
        <div>
          <Button onClick={addStep} disabled={steps.length >= MAX_STEPS}>
            <PlusIcon aria-hidden="true" />
            Add step ({steps.length}/{MAX_STEPS})
          </Button>
        </div>
      </div>

      {query.isError && query.data !== undefined ? (
        <ExploreStaleBanner
          prefix="Showing previous funnel"
          error={query.error}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      <Section
        title="Funnel Conversion"
        count={`${String(steps.length)} steps`}
      >
        {query.isPending ? (
          <State kind="loading">Computing funnel conversion…</State>
        ) : query.data === undefined ? (
          <ExploreQueryError
            error={query.error}
            fallback="Funnel query failed."
            onRetry={() => {
              void query.refetch();
            }}
          />
        ) : (
          <FunnelViz data={query.data} />
        )}
      </Section>
    </>
  );
}
