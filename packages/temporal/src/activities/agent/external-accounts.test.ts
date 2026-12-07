import { afterEach, describe, expect, test, vi } from "vitest";
import {
  airvpnAccountLastSuccessTimestampSeconds,
  airvpnSubscriptionExpiryTimestampSeconds,
  airvpnSubscriptionPremium,
  anticaptchaBalanceLastSuccessTimestampSeconds,
  anticaptchaBalanceUsd,
} from "#observability/metrics.ts";
import { externalAccountActivities } from "./external-accounts.ts";

const accountMocks = vi.hoisted(() => ({
  fetchAntiCaptchaBalance: vi.fn(),
  fetchAirVpnUserInfo: vi.fn(),
}));

vi.mock("@temporalio/activity", () => ({
  Context: { current: () => ({ cancellationSignal: undefined }) },
}));

vi.mock("#shared/billing/external-account-monitoring.ts", () => ({
  fetchAntiCaptchaBalance: accountMocks.fetchAntiCaptchaBalance,
  fetchAirVpnUserInfo: accountMocks.fetchAirVpnUserInfo,
}));

async function singleGaugeValue(gauge: {
  get: () => Promise<{ values: { value: number }[] }>;
}): Promise<number | undefined> {
  const metric = await gauge.get();
  return metric.values[0]?.value;
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  anticaptchaBalanceUsd.reset();
  anticaptchaBalanceLastSuccessTimestampSeconds.reset();
  airvpnSubscriptionExpiryTimestampSeconds.reset();
  airvpnSubscriptionPremium.reset();
  airvpnAccountLastSuccessTimestampSeconds.reset();
});

describe("reconcileExternalAccounts", () => {
  test("publishes Anti-Captcha and AirVPN gauges on success", async () => {
    vi.stubEnv("ANTI_CAPTCHA_API_KEY", "test-anti-captcha");
    vi.stubEnv("AIRVPN_API_KEY", "test-airvpn");
    accountMocks.fetchAntiCaptchaBalance.mockResolvedValueOnce({
      balanceUsd: 14.75,
    });
    accountMocks.fetchAirVpnUserInfo.mockResolvedValueOnce({
      premium: true,
      expirationUnixSeconds: 1_820_000_000,
      expirationDays: 90,
      expirationDate: "2027-09-03 12:26:40",
    });

    const snapshot =
      await externalAccountActivities.reconcileExternalAccounts();

    expect(snapshot.antiCaptcha).toEqual({ balanceUsd: 14.75 });
    expect(snapshot.airVpn?.premium).toBe(true);
    expect(await singleGaugeValue(anticaptchaBalanceUsd)).toBe(14.75);
    expect(
      await singleGaugeValue(anticaptchaBalanceLastSuccessTimestampSeconds),
    ).toBeGreaterThan(0);
    expect(
      await singleGaugeValue(airvpnSubscriptionExpiryTimestampSeconds),
    ).toBe(1_820_000_000);
    expect(await singleGaugeValue(airvpnSubscriptionPremium)).toBe(1);
    expect(
      await singleGaugeValue(airvpnAccountLastSuccessTimestampSeconds),
    ).toBeGreaterThan(0);
  });

  test("isolates provider failures so a healthy feed still updates", async () => {
    vi.stubEnv("ANTI_CAPTCHA_API_KEY", "test-anti-captcha");
    vi.stubEnv("AIRVPN_API_KEY", "test-airvpn");
    accountMocks.fetchAntiCaptchaBalance.mockRejectedValueOnce(
      new Error("Anti-Captcha unavailable"),
    );
    accountMocks.fetchAirVpnUserInfo.mockResolvedValueOnce({
      premium: false,
      expirationUnixSeconds: 1_790_000_000,
      expirationDays: 0,
      expirationDate: "2026-09-21 15:33:20",
    });

    await expect(
      externalAccountActivities.reconcileExternalAccounts(),
    ).rejects.toThrow("External account monitoring reconciliation incomplete");

    expect(await singleGaugeValue(anticaptchaBalanceUsd)).toBeUndefined();
    expect(
      await singleGaugeValue(anticaptchaBalanceLastSuccessTimestampSeconds),
    ).toBeUndefined();
    expect(
      await singleGaugeValue(airvpnSubscriptionExpiryTimestampSeconds),
    ).toBe(1_790_000_000);
    expect(await singleGaugeValue(airvpnSubscriptionPremium)).toBe(0);
    expect(
      await singleGaugeValue(airvpnAccountLastSuccessTimestampSeconds),
    ).toBeGreaterThan(0);
  });
});
