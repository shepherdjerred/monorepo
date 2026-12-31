import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { z } from "zod";
import { sha256Hex } from "./crypto.ts";
import { type VaultStore, VaultStoreError } from "./store.ts";

export type WebAuthnConfig = {
  readonly rpID: string;
  readonly rpName: string;
  readonly expectedOrigin: string;
  readonly operatorLogin: string;
};

/** An assertion may come from more than one of our pages. */
export type PasskeyCheckConfig = Omit<WebAuthnConfig, "expectedOrigin"> & {
  readonly expectedOrigin: string | string[];
};

const TransportSchema = z.enum(["ble", "hybrid", "internal", "nfc", "usb"]);

const ClientExtensionResultsSchema = z
  .object({
    appid: z.boolean().optional(),
    hmacCreateSecret: z.boolean().optional(),
    credProps: z.object({ rk: z.boolean().optional() }).optional(),
  })
  .default({});

const BaseCredentialFields = {
  id: z.string().min(1),
  rawId: z.string().min(1),
  type: z.literal("public-key"),
  authenticatorAttachment: z.enum(["cross-platform", "platform"]).optional(),
  clientExtensionResults: ClientExtensionResultsSchema,
};

function normalizeBaseCredential(d: {
  readonly id: string;
  readonly rawId: string;
  readonly type: "public-key";
  readonly authenticatorAttachment?: "cross-platform" | "platform" | undefined;
  readonly clientExtensionResults: z.infer<typeof ClientExtensionResultsSchema>;
}) {
  return {
    id: d.id,
    rawId: d.rawId,
    type: d.type,
    ...(d.authenticatorAttachment === undefined
      ? {}
      : { authenticatorAttachment: d.authenticatorAttachment }),
    clientExtensionResults: {
      ...(d.clientExtensionResults.appid === undefined
        ? {}
        : { appid: d.clientExtensionResults.appid }),
      ...(d.clientExtensionResults.hmacCreateSecret === undefined
        ? {}
        : { hmacCreateSecret: d.clientExtensionResults.hmacCreateSecret }),
      ...(d.clientExtensionResults.credProps?.rk === undefined
        ? {}
        : { credProps: { rk: d.clientExtensionResults.credProps.rk } }),
    },
  };
}

const RawRegistrationResponseSchema = z.object({
  ...BaseCredentialFields,
  response: z.object({
    clientDataJSON: z.string().min(1),
    attestationObject: z.string().min(1),
    authenticatorData: z.string().optional(),
    transports: z.array(TransportSchema).optional(),
    publicKeyAlgorithm: z.number().optional(),
    publicKey: z.string().optional(),
  }),
});

export const RegistrationResponseJsonSchema =
  RawRegistrationResponseSchema.transform((d): RegistrationResponseJSON => ({
    ...normalizeBaseCredential(d),
    response: {
      clientDataJSON: d.response.clientDataJSON,
      attestationObject: d.response.attestationObject,
      ...(d.response.authenticatorData === undefined
        ? {}
        : { authenticatorData: d.response.authenticatorData }),
      ...(d.response.transports === undefined
        ? {}
        : { transports: d.response.transports }),
      ...(d.response.publicKeyAlgorithm === undefined
        ? {}
        : { publicKeyAlgorithm: d.response.publicKeyAlgorithm }),
      ...(d.response.publicKey === undefined
        ? {}
        : { publicKey: d.response.publicKey }),
    },
  }));

const RawAuthenticationResponseSchema = z.object({
  ...BaseCredentialFields,
  response: z.object({
    clientDataJSON: z.string().min(1),
    authenticatorData: z.string().min(1),
    signature: z.string().min(1),
    userHandle: z.string().optional(),
  }),
});

export const AuthenticationResponseJsonSchema =
  RawAuthenticationResponseSchema.transform(
    (d): AuthenticationResponseJSON => ({
      ...normalizeBaseCredential(d),
      response: {
        clientDataJSON: d.response.clientDataJSON,
        authenticatorData: d.response.authenticatorData,
        signature: d.response.signature,
        ...(d.response.userHandle === undefined
          ? {}
          : { userHandle: d.response.userHandle }),
      },
    }),
  );

function filterTransports(raw: readonly string[]): AuthenticatorTransport[] {
  const out: AuthenticatorTransport[] = [];
  for (const t of raw) {
    const parsed = TransportSchema.safeParse(t);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/**
 * Coerce Base64URL public key into a pure `Uint8Array` (never a Node `Buffer`
 * subclass), matching `@simplewebauthn/server` v14 strict byte-array checks.
 */
function toPureUint8Array(b64url: string): Uint8Array<ArrayBuffer> {
  const buf = Buffer.from(b64url, "base64url");
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

export async function beginPasskeyRegistration(
  store: VaultStore,
  cfg: WebAuthnConfig,
): Promise<{
  readonly challengeId: string;
  readonly options: Awaited<ReturnType<typeof generateRegistrationOptions>>;
}> {
  const existing = store.listPasskeys();
  const options = await generateRegistrationOptions({
    rpName: cfg.rpName,
    rpID: cfg.rpID,
    userName: cfg.operatorLogin,
    userDisplayName: "Jerred (Iris Vault)",
    attestationType: "none",
    excludeCredentials: existing.map((pk) => ({
      id: pk.id,
      transports: filterTransports(pk.transports),
    })),
    // Management flow: omit authenticatorAttachment so Touch ID, Face ID,
    // hybrid QR, and YubiKey security keys are all supported.
    authenticatorSelection: {
      residentKey: "required",
      requireResidentKey: true,
      userVerification: "required",
    },
  });
  const challengeId = store.saveChallenge({
    challenge: options.challenge,
    purpose: "register",
  });
  return { challengeId, options };
}

export async function finishPasskeyRegistration(params: {
  readonly store: VaultStore;
  readonly cfg: WebAuthnConfig;
  readonly challengeId: string;
  readonly label: string;
  readonly response: RegistrationResponseJSON;
}): Promise<{ readonly credentialId: string }> {
  const chg = params.store.consumeChallenge(params.challengeId);
  if (chg?.purpose !== "register") {
    throw new VaultStoreError(400, "Invalid or expired registration challenge");
  }
  const verification = await verifyRegistrationResponse({
    response: params.response,
    expectedChallenge: chg.challenge,
    expectedOrigin: params.cfg.expectedOrigin,
    expectedRPID: params.cfg.rpID,
    requireUserVerification: true,
  });
  if (!verification.verified) {
    throw new VaultStoreError(403, "Passkey registration verification failed");
  }
  const { credential, credentialDeviceType, credentialBackedUp, aaguid } =
    verification.registrationInfo;
  const pubKeyB64 = Buffer.from(credential.publicKey).toString("base64url");
  params.store.savePasskey({
    id: credential.id,
    label: params.label.trim() || "Passkey",
    publicKeyB64: pubKeyB64,
    counter: credential.counter,
    transports: credential.transports ?? [],
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
    aaguid,
  });
  return { credentialId: credential.id };
}

export async function beginPasskeyAssertion(params: {
  readonly store: VaultStore;
  readonly cfg: PasskeyCheckConfig;
  readonly purpose: "approve" | "admin";
  readonly requestId?: string | undefined;
  readonly payloadBinding?: unknown;
}): Promise<{
  readonly challengeId: string;
  readonly options: Awaited<ReturnType<typeof generateAuthenticationOptions>>;
}> {
  const passkeys = params.store.listPasskeys();
  if (passkeys.length === 0) {
    throw new VaultStoreError(
      412,
      "No passkeys enrolled yet; complete /setup first",
    );
  }
  const options = await generateAuthenticationOptions({
    rpID: params.cfg.rpID,
    userVerification: "required",
    allowCredentials: passkeys.map((pk) => ({
      id: pk.id,
      transports: filterTransports(pk.transports),
    })),
  });
  const payloadHash =
    params.payloadBinding === undefined
      ? ""
      : sha256Hex(JSON.stringify(params.payloadBinding));
  const challengeId = params.store.saveChallenge({
    challenge: options.challenge,
    purpose: params.purpose,
    requestId: params.requestId,
    payloadHash,
  });
  return { challengeId, options };
}

export async function finishPasskeyAssertion(params: {
  readonly store: VaultStore;
  readonly cfg: PasskeyCheckConfig;
  readonly challengeId: string;
  readonly expectedPurpose: "approve" | "admin";
  readonly expectedRequestId?: string | undefined;
  readonly expectedPayloadBinding?: unknown;
  readonly response: AuthenticationResponseJSON;
}): Promise<{ readonly credentialId: string }> {
  const chg = params.store.consumeChallenge(params.challengeId);
  if (chg?.purpose !== params.expectedPurpose) {
    throw new VaultStoreError(400, "Invalid or expired passkey challenge");
  }
  if (
    params.expectedRequestId !== undefined &&
    chg.requestId !== params.expectedRequestId
  ) {
    throw new VaultStoreError(403, "Challenge requestId mismatch");
  }
  if (params.expectedPayloadBinding !== undefined) {
    const expectedHash = sha256Hex(
      JSON.stringify(params.expectedPayloadBinding),
    );
    if (expectedHash !== chg.payloadHash) {
      throw new VaultStoreError(
        403,
        "Approved selection changed after passkey challenge was issued",
      );
    }
  }
  const stored = params.store.getPasskey(params.response.id);
  if (stored === null) {
    throw new VaultStoreError(404, "Unknown passkey credential");
  }
  const verification = await verifyAuthenticationResponse({
    response: params.response,
    expectedChallenge: chg.challenge,
    expectedOrigin: params.cfg.expectedOrigin,
    expectedRPID: params.cfg.rpID,
    requireUserVerification: true,
    credential: {
      id: stored.id,
      publicKey: toPureUint8Array(stored.publicKeyB64),
      counter: stored.counter,
      transports: filterTransports(stored.transports),
    },
  });
  if (!verification.verified) {
    throw new VaultStoreError(403, "Passkey signature verification failed");
  }
  const newCounter = verification.authenticationInfo.newCounter;
  // Synced passkeys (iCloud Keychain / 1Password) routinely keep counter === 0.
  if (newCounter > stored.counter) {
    params.store.updatePasskeyCounter(stored.id, newCounter);
  }
  return { credentialId: stored.id };
}
