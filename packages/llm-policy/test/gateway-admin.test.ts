import {
  openGatewayAdmin,
  type TrustedOrigin,
} from "@shepherdjerred/llm-policy/gateway-admin";
import { expect, expectTypeOf, test, vi } from "vitest";

const ORIGIN = "https://gateway.example";

function setup() {
  const token = vi.fn(() => Promise.resolve("admin-fixture"));
  const fetchImpl = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(Response.json([])),
  );
  return { token, fetchImpl };
}

test("a refused origin gets no request, and the token is not asked for", async () => {
  const { token, fetchImpl } = setup();
  const opened = openGatewayAdmin({
    adminUrl: "https://elsewhere.example",
    trustedOrigin: () => {
      throw new Error("not trusted");
    },
    token,
    fetchImpl,
  });
  await expect(opened).rejects.toThrow("not trusted");
  expect(token).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("the origin check cannot be left out", async () => {
  const { token, fetchImpl } = setup();
  type Options = Parameters<typeof openGatewayAdmin>[0];
  expectTypeOf<Pick<Options, "trustedOrigin">>().toEqualTypeOf<{
    readonly trustedOrigin: TrustedOrigin;
  }>();
  const opened: unknown = Reflect.apply(openGatewayAdmin, undefined, [
    { adminUrl: ORIGIN, token, fetchImpl },
  ]);
  await expect(opened).rejects.toThrow(TypeError);
  expect(token).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("requests go to the origin that the check returns, not to the given URL", async () => {
  const { token, fetchImpl } = setup();
  const admin = await openGatewayAdmin({
    adminUrl: "https://user:password@gateway.example/other",
    trustedOrigin: () => ORIGIN,
    token,
    fetchImpl,
  });
  await admin.send({ method: "GET", path: "/keys" });
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    `${ORIGIN}/admin/v1/keys`,
  ]);
});

test("the origin is checked again for every request", async () => {
  const { token, fetchImpl } = setup();
  let trusted = true;
  const admin = await openGatewayAdmin({
    adminUrl: ORIGIN,
    trustedOrigin: () => {
      if (!trusted) throw new Error("not trusted");
      return ORIGIN;
    },
    token,
    fetchImpl,
  });
  trusted = false;
  await expect(async () =>
    admin.send({ method: "GET", path: "/keys" }),
  ).rejects.toThrow("not trusted");
  expect(fetchImpl).not.toHaveBeenCalled();
});
