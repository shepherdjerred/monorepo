import { openGatewayAdmin } from "@shepherdjerred/llm-policy/gateway-admin";
import { expect, test, vi } from "vitest";
import { trustedGatewayOrigin } from "#lib/llm/gateway-origin.ts";
import { DEFAULT_GATEWAY_ADMIN_URL } from "#lib/llm/proxy-env.ts";

const HOST = new URL(DEFAULT_GATEWAY_ADMIN_URL).host;

test.each([
  ["missing", ""],
  ["not a URL", HOST],
  ["another host", "https://gateway.example"],
  ["plain HTTP", `http://${HOST}`],
  ["another port", `https://${HOST}:8443`],
  ["the gateway's name as a subdomain", `https://${HOST}.example`],
  ["the gateway's name as a username", `https://${HOST}@gateway.example`],
])(
  "an admin URL that is %s is refused before any request",
  async (_, adminUrl) => {
    const token = vi.fn(() => Promise.resolve("admin-fixture"));
    const fetchImpl = vi.fn(() => Promise.resolve(Response.json([])));
    await expect(
      openGatewayAdmin({
        adminUrl,
        trustedOrigin: trustedGatewayOrigin,
        token,
        fetchImpl,
      }),
    ).rejects.toThrow("Refusing to send the LLM gateway admin token");
    expect(token).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  },
);

test("the real gateway is trusted", () => {
  expect(trustedGatewayOrigin(`${DEFAULT_GATEWAY_ADMIN_URL}/`)).toBe(
    DEFAULT_GATEWAY_ADMIN_URL,
  );
});
