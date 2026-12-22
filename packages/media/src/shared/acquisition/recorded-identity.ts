import { DefaultAcquisitionIdentitySchema } from "./library-management.ts";

/** Read the literal family. Null belongs to historical attempts; corrupt records never select a compatibility path. */
export function recordedAcquisitionIdentity(raw: unknown) {
  return DefaultAcquisitionIdentitySchema.nullable().parse(raw);
}
