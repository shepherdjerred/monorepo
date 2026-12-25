import type { Browser } from "patchright-core";
import { bestEffort } from "./types.ts";

/** The one Chrome process that every ephemeral context shares. */
export class SharedBrowser {
  private browser: Browser | null = null;
  private pending: Promise<Browser> | null = null;

  constructor(private readonly launch: () => Promise<Browser>) {}

  isRunning(): boolean {
    return this.browser?.isConnected() === true;
  }

  private async launchLocked(): Promise<Browser> {
    try {
      const browser = await this.launch();
      browser.on("disconnected", () => {
        if (this.browser === browser) this.browser = null;
      });
      this.browser = browser;
      return browser;
    } finally {
      this.pending = null;
    }
  }

  ensure(): Promise<Browser> {
    if (this.browser?.isConnected() === true) {
      return Promise.resolve(this.browser);
    }
    this.pending ??= this.launchLocked();
    return this.pending;
  }

  async close(): Promise<void> {
    const { browser } = this;
    if (browser === null) return;
    this.browser = null;
    await bestEffort(() => browser.close());
  }
}
