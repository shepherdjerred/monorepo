import {
  CostcoGraphqlAdapter as InnerCostcoGraphqlAdapter,
  type CostcoGraphqlAdapterConfig as InnerCostcoGraphqlAdapterConfig,
} from "./costco-graphql.ts";
import {
  FidelityNetBenefitsAdapter as InnerFidelityNetBenefitsAdapter,
  type FidelityNetBenefitsAdapterConfig as InnerFidelityNetBenefitsAdapterConfig,
} from "./fidelity-netbenefits.ts";
import {
  RobinhoodGoldAdapter as InnerRobinhoodGoldAdapter,
  type RobinhoodGoldAdapterConfig as InnerRobinhoodGoldAdapterConfig,
} from "./robinhood-gold.ts";
import {
  RobinhoodNummusAdapter as InnerRobinhoodNummusAdapter,
  type RobinhoodNummusAdapterConfig as InnerRobinhoodNummusAdapterConfig,
} from "./robinhood-nummus.ts";
import {
  claimSetupToken as innerClaimSetupToken,
  SimpleFinAdapter as InnerSimpleFinAdapter,
  type SimpleFinAdapterConfig as InnerSimpleFinAdapterConfig,
} from "./simplefin.ts";
import {
  SnapTradeAdapter as InnerSnapTradeAdapter,
  type SnapTradeAdapterConfig as InnerSnapTradeAdapterConfig,
} from "./snaptrade.ts";
import {
  TellerAdapter as InnerTellerAdapter,
  type TellerAdapterConfig as InnerTellerAdapterConfig,
} from "./teller.ts";
import {
  WalletFeedHmacAdapter as InnerWalletFeedHmacAdapter,
  type WalletFeedHmacAdapterConfig as InnerWalletFeedHmacAdapterConfig,
} from "./walletfeed.ts";
import {
  YahooEodPriceAdapter as InnerYahooEodPriceAdapter,
  type YahooEodPriceAdapterConfig as InnerYahooEodPriceAdapterConfig,
} from "./yahoo-eod.ts";

type Identity<T> = { [K in keyof T]: T[K] };

export class CostcoGraphqlAdapter extends InnerCostcoGraphqlAdapter {}
export type CostcoGraphqlAdapterConfig =
  Identity<InnerCostcoGraphqlAdapterConfig>;

export class FidelityNetBenefitsAdapter extends InnerFidelityNetBenefitsAdapter {}
export type FidelityNetBenefitsAdapterConfig =
  Identity<InnerFidelityNetBenefitsAdapterConfig>;

export class RobinhoodGoldAdapter extends InnerRobinhoodGoldAdapter {}
export type RobinhoodGoldAdapterConfig =
  Identity<InnerRobinhoodGoldAdapterConfig>;

export class RobinhoodNummusAdapter extends InnerRobinhoodNummusAdapter {}
export type RobinhoodNummusAdapterConfig =
  Identity<InnerRobinhoodNummusAdapterConfig>;

export function claimSetupToken(
  ...args: Parameters<typeof innerClaimSetupToken>
): ReturnType<typeof innerClaimSetupToken> {
  return innerClaimSetupToken(...args);
}
export class SimpleFinAdapter extends InnerSimpleFinAdapter {}
export type SimpleFinAdapterConfig = Identity<InnerSimpleFinAdapterConfig>;

export class SnapTradeAdapter extends InnerSnapTradeAdapter {}
export type SnapTradeAdapterConfig = Identity<InnerSnapTradeAdapterConfig>;

export class TellerAdapter extends InnerTellerAdapter {}
export type TellerAdapterConfig = Identity<InnerTellerAdapterConfig>;

export class WalletFeedHmacAdapter extends InnerWalletFeedHmacAdapter {}
export type WalletFeedHmacAdapterConfig =
  Identity<InnerWalletFeedHmacAdapterConfig>;

export class YahooEodPriceAdapter extends InnerYahooEodPriceAdapter {}
export type YahooEodPriceAdapterConfig =
  Identity<InnerYahooEodPriceAdapterConfig>;
