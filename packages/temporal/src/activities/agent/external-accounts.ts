import { Context } from "@temporalio/activity";
import {
  airvpnAccountLastSuccessTimestampSeconds,
  airvpnSubscriptionExpiryTimestampSeconds,
  airvpnSubscriptionPremium,
  anticaptchaBalanceLastSuccessTimestampSeconds,
  anticaptchaBalanceUsd,
} from "#observability/metrics.ts";
import {
  fetchAirVpnUserInfo,
  fetchAntiCaptchaBalance,
  type ExternalAccountSnapshot,
} from "#shared/billing/external-account-monitoring.ts";

function requiredEnvironment(name: string): string {
  const value = Bun.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is required for external account monitoring`);
  }
  return value;
}

export type ExternalAccountActivities = typeof externalAccountActivities;

export const externalAccountActivities = {
  /**
   * Poll Anti-Captcha prepaid balance and AirVPN subscription status as
   * Prometheus gauges. Each provider is polled independently so one upstream
   * outage never blanks the other's gauges or freshness timestamp.
   */
  async reconcileExternalAccounts(): Promise<ExternalAccountSnapshot> {
    const now = new Date();
    const signal = Context.current().cancellationSignal;
    const observed = Math.floor(now.getTime() / 1000);

    const [antiCaptchaResult, airVpnResult] = await Promise.allSettled([
      Promise.resolve().then(() =>
        fetchAntiCaptchaBalance({
          apiKey: requiredEnvironment("ANTI_CAPTCHA_API_KEY"),
          cancellationSignal: signal,
        }),
      ),
      Promise.resolve().then(() =>
        fetchAirVpnUserInfo({
          apiKey: requiredEnvironment("AIRVPN_API_KEY"),
          cancellationSignal: signal,
        }),
      ),
    ]);

    const errors: Error[] = [];
    let antiCaptcha: ExternalAccountSnapshot["antiCaptcha"] = null;
    let airVpn: ExternalAccountSnapshot["airVpn"] = null;

    if (antiCaptchaResult.status === "fulfilled") {
      antiCaptcha = antiCaptchaResult.value;
      anticaptchaBalanceUsd.set(
        { provider: "anticaptcha" },
        antiCaptcha.balanceUsd,
      );
      anticaptchaBalanceLastSuccessTimestampSeconds.set(
        { provider: "anticaptcha" },
        observed,
      );
    } else {
      errors.push(
        new Error("Anti-Captcha balance poll failed", {
          cause: antiCaptchaResult.reason,
        }),
      );
    }

    if (airVpnResult.status === "fulfilled") {
      airVpn = airVpnResult.value;
      airvpnSubscriptionExpiryTimestampSeconds.set(
        { provider: "airvpn" },
        airVpn.expirationUnixSeconds,
      );
      airvpnSubscriptionPremium.set(
        { provider: "airvpn" },
        airVpn.premium ? 1 : 0,
      );
      airvpnAccountLastSuccessTimestampSeconds.set(
        { provider: "airvpn" },
        observed,
      );
    } else {
      errors.push(
        new Error("AirVPN userinfo poll failed", {
          cause: airVpnResult.reason,
        }),
      );
    }

    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        "External account monitoring reconciliation incomplete",
      );
    }

    return {
      observedAt: now.toISOString(),
      antiCaptcha,
      airVpn,
    };
  },
};
