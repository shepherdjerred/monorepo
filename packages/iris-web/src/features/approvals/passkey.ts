import "webauthn-polyfills";
import {
  VerifyTaskInputSchema,
  type TaskChallenge,
  type VerifyTaskInput,
} from "@shepherdjerred/iris-protocol/permissions";
import { z } from "zod";

const RequestOptionsSchema = z.object({
  challenge: z.string().min(1),
  rpId: z.string().min(1),
  timeout: z.number().exactOptional(),
  userVerification: z.string().exactOptional(),
  allowCredentials: z
    .array(
      z.object({
        id: z.string().min(1),
        type: z.literal("public-key"),
        transports: z.array(z.string()).exactOptional(),
      }),
    )
    .exactOptional(),
});

/** Asks for Face ID or Touch ID, and returns what the vault checks. */
export async function signWithPasskey(
  challenge: TaskChallenge,
): Promise<VerifyTaskInput["response"]> {
  if (!("PublicKeyCredential" in globalThis)) {
    throw new Error("This browser can't use passkeys.");
  }
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(
    RequestOptionsSchema.parse(challenge.options),
  );
  const credential = await navigator.credentials.get({ publicKey });
  if (!(credential instanceof PublicKeyCredential)) {
    throw new TypeError("No passkey was used.");
  }
  return VerifyTaskInputSchema.shape.response.parse(credential.toJSON());
}

export function describeApprovalError(error: unknown): string {
  // Browsers report closing the prompt and running out of time the same way.
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "The passkey prompt was closed, so nothing was approved.";
  }
  return error instanceof Error ? error.message : "Could not approve this.";
}
