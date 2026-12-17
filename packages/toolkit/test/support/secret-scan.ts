type SecretKind =
  | "anthropic-key"
  | "openai-key"
  | "openai-session"
  | "linear-key"
  | "jwt"
  | "onepassword-service-account"
  | "github-token"
  | "private-key"
  | "private-key-base64";

export type SecretMatch = {
  readonly offset: number;
  readonly length: number;
  readonly kind: SecretKind;
};

const PATTERNS: readonly { kind: SecretKind; pattern: RegExp }[] = [
  { kind: "anthropic-key", pattern: /sk-ant-(?:api|admin)\d\d-[\w-]{40,}/g },
  { kind: "openai-key", pattern: /sk-proj-[\w-]{40,240}/g },
  { kind: "openai-session", pattern: /sess-[A-Za-z0-9]{40}/g },
  { kind: "linear-key", pattern: /lin_api_[A-Za-z0-9]{40}/g },
  { kind: "jwt", pattern: /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g },
  { kind: "onepassword-service-account", pattern: /ops_eyJ[\w+/=-]{100,}/g },
  {
    kind: "github-token",
    pattern: /(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_\w{22,255})/g,
  },
  {
    kind: "private-key",
    pattern:
      /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]{16,16384}?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/g,
  },
  {
    kind: "private-key-base64",
    pattern: /LS0tLS1CRUdJTi[A-Za-z0-9+/]{20,}={0,2}/g,
  },
];

function isBase64PrivateKey(token: string): boolean {
  const decoded = Buffer.from(token, "base64").toString("latin1");
  return /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(decoded);
}

export function findSecrets(bytes: Uint8Array): SecretMatch[] {
  const text = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    bytes.length,
  ).toString("latin1");
  const matches: SecretMatch[] = [];
  for (const { kind, pattern } of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      if (kind === "private-key-base64" && !isBase64PrivateKey(match[0])) {
        continue;
      }
      matches.push({ offset: match.index, length: match[0].length, kind });
    }
  }
  return matches.toSorted((a, b) => a.offset - b.offset);
}
