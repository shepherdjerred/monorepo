import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import { z } from "zod";

/** The forum's address as a browser on https would see it. */
export const secureForum = "https://127.0.0.1:18796";
const host = "127.0.0.1";

const base64url = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString("base64url");
const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest();

/** The few CBOR values a passkey needs: short strings, and byte strings under 64 KiB. */
const text = (value: string) =>
  Buffer.concat([Buffer.from([0x60 + value.length]), Buffer.from(value)]);
const bytes = (value: Uint8Array) => {
  const head = Buffer.from([0x59, 0, 0]);
  head.writeUInt16BE(value.length, 1);
  return Buffer.concat([head, value]);
};

/** A passkey kept in memory, following the WebAuthn specification. */
export class Passkey {
  private readonly id = randomBytes(32);
  private readonly pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  private uses = 0;

  private clientData(type: string, challenge: string) {
    return Buffer.from(
      JSON.stringify({
        type,
        challenge: base64url(Buffer.from(challenge)),
        origin: secureForum,
        crossOrigin: false,
      }),
    );
  }
  /** Flags: 1 for present, 4 for verified, 64 when a new key follows. */
  private authenticatorData(flags: number) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.uses);
    return Buffer.concat([sha256(host), Buffer.from([flags]), counter]);
  }
  private payload(answer: Record<string, Uint8Array>) {
    return JSON.stringify({
      id: this.id.toString("base64"),
      rawId: this.id.toString("base64"),
      type: "public-key",
      ...Object.fromEntries(
        Object.entries(answer).map(([name, value]) => [
          name,
          Buffer.from(value).toString("base64"),
        ]),
      ),
    });
  }

  /** What a browser sends to add this passkey. */
  register(challenge: string) {
    const { x, y } = z
      .object({ x: z.string(), y: z.string() })
      .parse(this.pair.publicKey.export({ format: "jwk" }));
    const key = Buffer.concat([
      Buffer.from([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21]),
      bytes(Buffer.from(x, "base64url")),
      Buffer.from([0x22]),
      bytes(Buffer.from(y, "base64url")),
    ]);
    const data = Buffer.concat([
      this.authenticatorData(0x45),
      Buffer.alloc(16),
      Buffer.from([0, this.id.length]),
      this.id,
      key,
    ]);
    return this.payload({
      clientDataJSON: this.clientData("webauthn.create", challenge),
      attestationObject: Buffer.concat([
        Buffer.from([0xa3]),
        text("fmt"),
        text("none"),
        text("attStmt"),
        Buffer.from([0xa0]),
        text("authData"),
        bytes(data),
      ]),
    });
  }

  /** What a browser sends to sign in with this passkey. */
  answer(challenge: string) {
    this.uses++;
    const data = this.authenticatorData(0x05);
    const client = this.clientData("webauthn.get", challenge);
    const signature = createSign("sha256")
      .update(Buffer.concat([data, sha256(client)]))
      .sign(this.pair.privateKey);
    return this.payload({
      clientDataJSON: client,
      authenticatorData: data,
      signature,
    });
  }
}
