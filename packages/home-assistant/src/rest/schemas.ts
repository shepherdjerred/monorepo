import { z } from "zod";

export const EntityState = z.object({
  entity_id: z.string(),
  state: z.string(),
  attributes: z.record(z.string(), z.unknown()),
  last_changed: z.string().optional(),
  last_updated: z.string().optional(),
  last_reported: z.string().optional(),
  context: z
    .object({
      id: z.string(),
      parent_id: z.string().nullable().optional(),
      user_id: z.string().nullable().optional(),
    })
    .optional(),
});

export type EntityState = z.infer<typeof EntityState>;

export const HaConfig = z
  .object({
    location_name: z.string(),
    latitude: z.number(),
    longitude: z.number(),
    elevation: z.number(),
    time_zone: z.string(),
    version: z.string(),
    components: z.array(z.string()),
    unit_system: z.record(z.string(), z.string()),
  })
  .loose();

export type HaConfig = z.infer<typeof HaConfig>;

/**
 * Default POST /api/services/{domain}/{service} response: a list of entity
 * states that changed as a result of the call.
 */
export const ServiceCallChangedStates = z.array(EntityState);

export type ServiceCallChangedStates = z.infer<typeof ServiceCallChangedStates>;

/**
 * Response shape when the request includes `?return_response`. Home Assistant
 * returns an object with `service_response` (service-provided payload) and
 * optionally `changed_states`. We keep the schema `.loose()` so additional
 * top-level fields HA may add in future versions don't break parsing.
 */
export const ServiceCallWithResponse = z
  .object({
    service_response: z.unknown(),
    changed_states: z.array(EntityState).optional(),
  })
  .loose();

export type ServiceCallWithResponse = z.infer<typeof ServiceCallWithResponse>;

export const ServiceCallResult = z.union([
  ServiceCallChangedStates,
  ServiceCallWithResponse,
]);

export type ServiceCallResult = z.infer<typeof ServiceCallResult>;

export const FireEventResponse = z.object({
  message: z.string(),
});

export type FireEventResponse = z.infer<typeof FireEventResponse>;

export const HistoryResponse = z.array(z.array(EntityState));

export type HistoryResponse = z.infer<typeof HistoryResponse>;

export const LogbookEntry = z
  .object({
    when: z.iso.datetime({ offset: true }),
    entity_id: z.string().optional(),
    state: z.string().optional(),
    context_event_type: z.string().optional(),
    context_domain: z.string().optional(),
    context_service: z.string().optional(),
  })
  .loose();

export type LogbookEntry = z.infer<typeof LogbookEntry>;

export const ConfigEntryDiagnostics = z
  .object({
    home_assistant: z.record(z.string(), z.unknown()),
    custom_components: z.record(z.string(), z.unknown()),
    integration_manifest: z.record(z.string(), z.unknown()),
    setup_times: z.record(z.string(), z.unknown()),
    data: z.unknown(),
    issues: z.array(z.unknown()),
  })
  .loose();

export type ConfigEntryDiagnostics = z.infer<typeof ConfigEntryDiagnostics>;

export const HaServiceInfo = z
  .object({
    name: z.string().optional(),
    description: z.string().optional(),
    fields: z.record(z.string(), z.unknown()).optional(),
    target: z.unknown().optional(),
    response: z.unknown().optional(),
  })
  .loose();

export type HaServiceInfo = z.infer<typeof HaServiceInfo>;

export const HaServiceDomain = z.object({
  domain: z.string(),
  services: z.record(z.string(), HaServiceInfo),
});

export type HaServiceDomain = z.infer<typeof HaServiceDomain>;
