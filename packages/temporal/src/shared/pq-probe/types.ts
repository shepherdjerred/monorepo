import { z } from "zod/v4";

/** How the probe reaches the TLS handshake on an endpoint. */
export const PqProbeProtocolSchema = z.enum([
  "tls",
  "smtp-starttls",
  "postgres-sslrequest",
]);
export type PqProbeProtocol = z.infer<typeof PqProbeProtocolSchema>;

const EndpointBaseSchema = {
  /** Stable metric label; never reuse one for a different endpoint. */
  id: z.string().regex(/^[a-z0-9][a-z0-9.:-]*$/u),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65_535),
  protocol: PqProbeProtocolSchema,
};

/**
 * One probed endpoint and what it is expected to negotiate. A `post-quantum`
 * endpoint alerts when it negotiates a classical group or cannot be probed. A
 * `classical` endpoint is only recorded; its reason names the tracked work
 * that will flip it.
 */
export const PqProbeEndpointSchema = z.discriminatedUnion("expectation", [
  z.strictObject({
    ...EndpointBaseSchema,
    expectation: z.literal("post-quantum"),
  }),
  z.strictObject({
    ...EndpointBaseSchema,
    expectation: z.literal("classical"),
    reason: z.string().min(1),
  }),
]);
export type PqProbeEndpoint = z.infer<typeof PqProbeEndpointSchema>;

/** What `node-probe.ts` prints: a connection failure is a result, not a crash. */
export const NodeProbeOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    protocol: z.string().nullable(),
    group: z.string().min(1),
    groupType: z.string().optional(),
  }),
  z.strictObject({ ok: z.literal(false), error: z.string() }),
]);
export type NodeProbeOutput = z.infer<typeof NodeProbeOutputSchema>;

export type PqProbeResult = {
  readonly id: string;
  readonly expectation: PqProbeEndpoint["expectation"];
  /** The negotiated group, absent when the probe failed. */
  readonly group: string | undefined;
  /** True only when the probe succeeded and negotiated a hybrid PQ group. */
  readonly postQuantum: boolean;
  readonly error: string | undefined;
  /** Whether the result contradicts the endpoint's expectation. */
  readonly regression: boolean;
};

export type PqProbeReport = {
  readonly results: readonly PqProbeResult[];
  readonly regressions: readonly string[];
};

/**
 * Hybrid and pure ML-KEM groups, and the pre-standard Kyber draft names some
 * servers still report. Every other group (X25519, secp256r1, ...) is classical.
 */
export function isPostQuantumGroup(group: string): boolean {
  return /mlkem|kyber/iu.test(group);
}
