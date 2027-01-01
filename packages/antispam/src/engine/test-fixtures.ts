import type {
  AccountPolicyConfig,
  IncomingEmail,
  PipelineContext,
} from "./types.ts";

export function makeEmail(
  overrides: Partial<IncomingEmail> = {},
): IncomingEmail {
  return {
    id: "msg-1",
    accountId: "acc-1",
    folderPath: "INBOX",
    subject: "Hello",
    fromAddress: "sender@unknown.example",
    toAddresses: ["contact@sjer.red"],
    receivedAt: "2026-01-01T00:00:00Z",
    deliveredTo: "contact@sjer.red",
    eventSeq: 1n,
    ...overrides,
  };
}

export function makePolicy(
  overrides: Partial<AccountPolicyConfig> = {},
): AccountPolicyConfig {
  return {
    accountId: "acc-1",
    emailAddress: "main@sjer.red",
    provider: "imap",
    mode: "shadow",
    targetFolder: "Suspected Spam",
    useNativeSpamFolder: true,
    recruitingPolicy: "keep_inbox",
    referralPolicy: "keep_inbox",
    filterMarketing: false,
    ...overrides,
  };
}

export function makeContext(
  overrides: Partial<PipelineContext> = {},
): PipelineContext {
  return {
    accountPolicy: makePolicy(),
    rules: [],
    isRescued: () => false,
    isSentRecipient: () => false,
    isRepliedThread: () => false,
    getSprayHits: () => [],
    getRecentFeedback: () => [],
    ...overrides,
  };
}
