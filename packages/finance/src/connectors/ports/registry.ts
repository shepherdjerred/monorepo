import type {
  HoldingsProvider,
  PriceProvider,
  SyncProvider,
  WebhookIngestAdapter,
} from "./interfaces.ts";

export type SwapResult = {
  readonly accountId: string;
  readonly previousAdapterKey: string | undefined;
  readonly currentAdapterKey: string;
};

export class ConnectorRegistry {
  private readonly syncProviders = new Map<string, SyncProvider>();
  private readonly holdingsProviders = new Map<string, HoldingsProvider>();
  private readonly webhookAdapters = new Map<string, WebhookIngestAdapter>();
  private readonly priceProviders = new Map<string, PriceProvider>();

  private readonly accountSyncBindings = new Map<string, string>();
  private readonly accountHoldingsBindings = new Map<string, string>();

  registerSyncProvider(provider: SyncProvider): this {
    this.syncProviders.set(provider.adapterKey, provider);
    return this;
  }

  registerHoldingsProvider(provider: HoldingsProvider): this {
    this.holdingsProviders.set(provider.adapterKey, provider);
    return this;
  }

  registerWebhookAdapter(adapter: WebhookIngestAdapter): this {
    this.webhookAdapters.set(adapter.adapterKey, adapter);
    return this;
  }

  registerPriceProvider(provider: PriceProvider): this {
    this.priceProviders.set(provider.adapterKey, provider);
    return this;
  }

  findSyncProvider(adapterKey: string): SyncProvider | undefined {
    return this.syncProviders.get(adapterKey);
  }

  getSyncProvider(adapterKey: string): SyncProvider {
    const provider = this.syncProviders.get(adapterKey);
    if (provider === undefined) {
      throw new Error(`SyncProvider not registered: ${adapterKey}`);
    }
    return provider;
  }

  getHoldingsProvider(adapterKey: string): HoldingsProvider {
    const provider = this.holdingsProviders.get(adapterKey);
    if (provider === undefined) {
      throw new Error(`HoldingsProvider not registered: ${adapterKey}`);
    }
    return provider;
  }

  getWebhookAdapter(adapterKey: string): WebhookIngestAdapter {
    const adapter = this.webhookAdapters.get(adapterKey);
    if (adapter === undefined) {
      throw new Error(`WebhookIngestAdapter not registered: ${adapterKey}`);
    }
    return adapter;
  }

  getPriceProvider(adapterKey: string): PriceProvider {
    const provider = this.priceProviders.get(adapterKey);
    if (provider === undefined) {
      throw new Error(`PriceProvider not registered: ${adapterKey}`);
    }
    return provider;
  }

  bindAccountSyncProvider(accountId: string, adapterKey: string): SwapResult {
    this.getSyncProvider(adapterKey);
    const previousAdapterKey = this.accountSyncBindings.get(accountId);
    this.accountSyncBindings.set(accountId, adapterKey);
    return {
      accountId,
      previousAdapterKey,
      currentAdapterKey: adapterKey,
    };
  }

  swapAccountSyncProvider(
    accountId: string,
    newAdapterKey: string,
  ): SwapResult {
    return this.bindAccountSyncProvider(accountId, newAdapterKey);
  }

  getSyncProviderForAccount(accountId: string): SyncProvider {
    const adapterKey = this.accountSyncBindings.get(accountId);
    if (adapterKey === undefined) {
      throw new Error(`No SyncProvider bound to account: ${accountId}`);
    }
    return this.getSyncProvider(adapterKey);
  }

  bindAccountHoldingsProvider(
    accountId: string,
    adapterKey: string,
  ): SwapResult {
    this.getHoldingsProvider(adapterKey);
    const previousAdapterKey = this.accountHoldingsBindings.get(accountId);
    this.accountHoldingsBindings.set(accountId, adapterKey);
    return {
      accountId,
      previousAdapterKey,
      currentAdapterKey: adapterKey,
    };
  }

  swapAccountHoldingsProvider(
    accountId: string,
    newAdapterKey: string,
  ): SwapResult {
    return this.bindAccountHoldingsProvider(accountId, newAdapterKey);
  }

  getHoldingsProviderForAccount(accountId: string): HoldingsProvider {
    const adapterKey = this.accountHoldingsBindings.get(accountId);
    if (adapterKey === undefined) {
      throw new Error(`No HoldingsProvider bound to account: ${accountId}`);
    }
    return this.getHoldingsProvider(adapterKey);
  }

  listSyncAdapterKeys(): string[] {
    return [...this.syncProviders.keys()];
  }

  listHoldingsAdapterKeys(): string[] {
    return [...this.holdingsProviders.keys()];
  }

  listWebhookAdapterKeys(): string[] {
    return [...this.webhookAdapters.keys()];
  }

  listPriceAdapterKeys(): string[] {
    return [...this.priceProviders.keys()];
  }

  listAccountBindings(): {
    readonly sync: Readonly<Record<string, string>>;
    readonly holdings: Readonly<Record<string, string>>;
  } {
    return {
      sync: Object.fromEntries(this.accountSyncBindings.entries()),
      holdings: Object.fromEntries(this.accountHoldingsBindings.entries()),
    };
  }
}
