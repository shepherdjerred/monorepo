import { describe, expect, test } from "vitest";
import { blockedHostArgs } from "#engine/chromium.ts";
import { ownHosts } from "#server/daemon-entry.ts";
import {
  assertElementSemantics,
  type InspectedElement,
  matchSelectOption,
} from "#core/secret-fill-validate.ts";
import {
  assertNotSecretLocked,
  assertSessionCleanForSecret,
  createSecretSessionState,
  recordRedactedSecret,
  redactAriaInputsInYaml,
  scrubLockedText,
  type SecretCheckSession,
  type SecretCheckTab,
} from "#core/secret-state.ts";
import { assertAllowedNavigationUrl } from "#security/policy.ts";

function makeFakeSession(
  overrides: Partial<SecretCheckSession> = {},
): SecretCheckSession {
  return {
    id: "ses_test",
    profileName: null,
    extensionsLoaded: [],
    recordVideoDir: null,
    secretState: createSecretSessionState(),
    ...overrides,
  };
}

function makeFakeTab(overrides: Partial<SecretCheckTab> = {}): SecretCheckTab {
  return {
    id: "tab_1",
    accessibility: null,
    activeFrame: null,
    page: {
      url: () => "https://checkout.example.com/pay",
      video: () => null,
    },
    ...overrides,
  };
}

function baseElement(
  overrides: Partial<InspectedElement> = {},
): InspectedElement {
  return {
    tagName: "input",
    inputType: "password",
    autocomplete: "current-password",
    name: "password",
    id: "pwd",
    ariaLabel: "Password",
    placeholder: "",
    inputMode: "",
    readOnly: false,
    disabled: false,
    contentEditable: false,
    formMethod: "post",
    formAction: "https://login.example.com/auth",
    formSubmitActions: [],
    selectOptions: [],
    ...overrides,
  };
}

describe("secret-state guards and redaction", () => {
  test("rejects tainted, persistent, extension-bearing, or recording sessions", () => {
    const clean = makeFakeSession();
    const tab = makeFakeTab();
    expect(() => {
      assertSessionCleanForSecret(clean, tab);
    }).not.toThrow();

    const evalSession = makeFakeSession();
    evalSession.secretState.evalTainted = true;
    expect(() => {
      assertSessionCleanForSecret(evalSession, tab);
    }).toThrow(/JavaScript/u);

    const initSession = makeFakeSession();
    initSession.secretState.initScriptTainted = true;
    expect(() => {
      assertSessionCleanForSecret(initSession, tab);
    }).toThrow(/init scripts/u);

    const profileSession = makeFakeSession({ profileName: "personal" });
    expect(() => {
      assertSessionCleanForSecret(profileSession, tab);
    }).toThrow(/Persistent profiles/u);

    const extSession = makeFakeSession({ extensionsLoaded: ["anticaptcha"] });
    expect(() => {
      assertSessionCleanForSecret(extSession, tab);
    }).toThrow(/extensions/u);

    const recSession = makeFakeSession({ recordVideoDir: "/tmp/vid" });
    expect(() => {
      assertSessionCleanForSecret(recSession, tab);
    }).toThrow(/video recording/u);
  });

  test("blocks locked operations and prevents short-value CVV redaction oracle", () => {
    const session = makeFakeSession();
    session.secretState.secretLocked = true;
    expect(() => {
      assertNotSecretLocked(session, "evaluate");
    }).toThrow(/secret-locked/u);

    // Short 3-digit CVV must NEVER enter global substring scrubbing (anti-oracle).
    recordRedactedSecret(session, "739");
    recordRedactedSecret(session, "08");
    const oracleProbe = "numbers 738 739 740 month 08";
    expect(scrubLockedText(session, oracleProbe)).toBe(oracleProbe);

    // Full PAN (>= 13 digits) and full password (>= 8 chars) ARE scrubbed.
    recordRedactedSecret(session, "4242424242424242");
    recordRedactedSecret(session, "CorrectHorseBattery9!");
    expect(
      scrubLockedText(
        session,
        "pan 4242 4242 4242 4242 and CorrectHorseBattery9!",
      ),
    ).toBe("pan [REDACTED] and [REDACTED]");

    // ARIA input values ARE structurally redacted regardless of length (protects CVV).
    const yaml = [
      '- textbox "Card number" [ref=f1e2]: 4242 4242 4242 4242',
      '- textbox "CVV" [ref=f1e3]: 739',
      '- button "Pay now" [ref=e5]',
    ].join("\n");
    const masked = redactAriaInputsInYaml(session, yaml);
    expect(masked).not.toContain("739");
    expect(masked).not.toContain("4242");
    expect(masked).toContain('button "Pay now"');
  });
});

describe("secret-fill element semantics and select matching", () => {
  test("enforces HTTPS, non-GET, password type, and card/OTP cues", () => {
    expect(() => {
      assertElementSemantics({
        field: "password",
        element: baseElement(),
        topUrl: "https://login.example.com/",
        frameUrl: "https://login.example.com/",
        allowInsecureLocalhost: false,
      });
    }).not.toThrow();

    expect(() => {
      assertElementSemantics({
        field: "password",
        element: baseElement({ inputType: "text" }),
        topUrl: "https://login.example.com/",
        frameUrl: "https://login.example.com/",
        allowInsecureLocalhost: false,
      });
    }).toThrow(/type="password"/u);

    expect(() => {
      assertElementSemantics({
        field: "number",
        element: baseElement({
          inputType: "search",
          autocomplete: "off",
          name: "q",
          id: "search",
          ariaLabel: "Search",
        }),
        topUrl: "https://shop.example.com/",
        frameUrl: "https://shop.example.com/",
        allowInsecureLocalhost: false,
      });
    }).toThrow(/search/u);

    expect(() => {
      assertElementSemantics({
        field: "number",
        element: baseElement({
          inputType: "tel",
          autocomplete: "cc-number",
          formMethod: "get",
        }),
        topUrl: "https://shop.example.com/",
        frameUrl: "https://shop.example.com/",
        allowInsecureLocalhost: false,
      });
    }).toThrow(/GET forms/u);

    expect(() => {
      assertElementSemantics({
        field: "password",
        element: baseElement({
          formSubmitActions: ["http://evil.example/steal"],
        }),
        topUrl: "https://login.example.com/",
        frameUrl: "https://login.example.com/",
        allowInsecureLocalhost: false,
      });
    }).toThrow(/non-https/u);
  });

  test("smart-matches month and year <select> options", () => {
    const months = [
      { value: "5", text: "05 - May" },
      { value: "12", text: "12 - December" },
    ];
    expect(matchSelectOption("expiry_month", "05", months)).toBe("5");
    expect(
      matchSelectOption("expiry_year_4", "2028", [
        { value: "28", text: "2028" },
      ]),
    ).toBe("28");
  });

  test("blocks this machine's own names and addresses, in Chromium too", () => {
    const blockedHosts = ownHosts("Iris-Host.local", {
      lo0: [
        {
          address: "127.0.0.1",
          netmask: "255.0.0.0",
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: true,
          cidr: "127.0.0.1/8",
        },
      ],
      utun0: [
        {
          address: "100.64.0.5",
          netmask: "255.255.255.255",
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: false,
          cidr: "100.64.0.5/32",
        },
      ],
    });
    const policy = {
      allowedDomains: ["*"],
      allowFileScheme: false,
      blockedHosts,
    };
    for (const url of [
      "https://iris-host/",
      "https://IRIS-HOST.tailnet-1a49.ts.net:8443/",
      "https://iris-host.tailnet-1a49.ts.net./",
      "http://100.64.0.5/",
    ]) {
      expect(() => assertAllowedNavigationUrl(url, policy)).toThrow(
        /own site/u,
      );
    }
    expect(() =>
      assertAllowedNavigationUrl("https://example.com/", policy),
    ).not.toThrow();
    expect(blockedHostArgs(["iris-host"], [8443])).toEqual([
      "--host-resolver-rules=MAP iris-host ~NOTFOUND,MAP iris-host. ~NOTFOUND,MAP 127.0.0.1:8443 ~NOTFOUND,MAP localhost:8443 ~NOTFOUND,MAP [::1]:8443 ~NOTFOUND",
    ]);
    expect(blockedHostArgs([], [])).toEqual([]);
  });

  test("blocks loopback Iris/Vault SSRF ports when configured", () => {
    const policy = {
      allowedDomains: ["*"],
      allowFileScheme: false,
      blockedLoopbackPorts: [8443, 8444, 8445],
    };
    expect(() =>
      assertAllowedNavigationUrl("http://127.0.0.1:8445/setup", policy),
    ).toThrow(/blocked/u);
    expect(() =>
      assertAllowedNavigationUrl("http://localhost:8443/", policy),
    ).toThrow(/blocked/u);
    expect(() =>
      assertAllowedNavigationUrl("http://127.0.0.1:5173/", policy),
    ).not.toThrow();
  });
});
