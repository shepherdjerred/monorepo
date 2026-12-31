import { randomBytes } from "node:crypto";

/** The chat and tool call a sandboxed command belongs to, as the daemon knows it. */
export type ExecOwner = {
  readonly sessionId: string;
  readonly toolCallId: string;
  readonly delegateDepth: number;
};

export const EXEC_TOKEN_HEADER = "X-Iris-Exec-Token";

/**
 * One random token per running command. The broker takes the chat from the
 * token, never from the request: a command can write any chat ID it likes,
 * including one whose approvals it does not have.
 */
export class ExecTokenRegistry {
  private readonly owners = new Map<string, ExecOwner>();

  issue(owner: ExecOwner): {
    readonly token: string;
    readonly revoke: () => void;
  } {
    const token = randomBytes(32).toString("base64url");
    this.owners.set(token, owner);
    return {
      token,
      revoke: () => {
        this.owners.delete(token);
      },
    };
  }

  resolve(token: string | null): ExecOwner | null {
    return token === null ? null : (this.owners.get(token) ?? null);
  }
}
