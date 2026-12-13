export function verifyFrozenIntent(
  raw: unknown,
  pem: string,
  expected: { intentId: string; podUid: string },
): {
  requestId: string;
  sourceRevision: string;
  buildNumber: string;
  originalArtifacts: unknown[];
  targets: string[];
};
export function main(): Promise<void>;
