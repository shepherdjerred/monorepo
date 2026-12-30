import {
  IdentityRejectedError,
  machineToken,
  type IdentityScheme,
} from "@shepherdjerred/console-server";
import { EXPERIMENTS_OPERATOR_HEADER } from "./contract.ts";
import type { OperatorVerifier } from "./operator-identity.ts";

/** A tailnet operator, verified through the private ingress proxy. */
function operatorIdentity(verifyOperator: OperatorVerifier): IdentityScheme {
  return async ({ request, peerAddress }) => {
    const operator = await verifyOperator(request, peerAddress);
    if ("status" in operator) {
      throw new IdentityRejectedError(operator.status, operator.error, {
        reported: operator.status === 503,
      });
    }
    return { kind: "viewer", login: operator.login, displayName: null };
  };
}

/**
 * Hub's service credential plus the operator Hub verified, named in the
 * operator header. The request is refused unless both hold.
 */
function hubIdentity(options: {
  hubToken: string;
  operatorLogins: readonly string[];
}): IdentityScheme {
  const verifyHubToken = machineToken({
    credentials: [{ id: "hub", token: options.hubToken, scopes: ["hub"] }],
  });
  return async (input) => {
    let verified;
    try {
      verified = await verifyHubToken(input);
    } catch (error) {
      if (error instanceof IdentityRejectedError) {
        throw new IdentityRejectedError(401, "Invalid Hub service credential");
      }
      throw error;
    }
    if (verified === undefined) {
      throw new IdentityRejectedError(401, "Invalid Hub service credential");
    }
    const login = input.request.headers.get(EXPERIMENTS_OPERATOR_HEADER);
    if (login === null || !options.operatorLogins.includes(login)) {
      throw new IdentityRejectedError(403, "Verified operator required");
    }
    return { kind: "viewer", login, displayName: null };
  };
}

export const ServerIdentity = {
  operator: operatorIdentity,
  hub: hubIdentity,
};
