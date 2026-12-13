package com.shepherdjerred.thestorm.economy.app;

import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;

/**
 * The currencies the ledger keeps apart. Every balance and transfer names one; a transfer never
 * converts between them.
 */
public enum CurrencyId {

  /** Crystals (CR), The Storm's survival currency. */
  CRYSTALS("crystals"),

  /** Search and Destroy credits, earned and spent only in that game. */
  SND_CREDITS("snd_credits"),

  /**
   * Festival Tokens (FT), earned from seasonal event activities and spent in event shops. They
   * carry over from one event to the next.
   */
  FESTIVAL_TOKENS("festival_tokens");

  private final String key;

  CurrencyId(String key) {
    this.key = key;
  }

  /** The stable key stored in the database and written in {@code economy.yml} and commands. */
  public String key() {
    return key;
  }

  /** The currency stored as {@code key}; an unknown key is a broken contract. */
  public static CurrencyId fromKey(String key) {
    return Arrays.stream(values())
        .filter(currency -> currency.key.equals(key))
        .findFirst()
        .orElseThrow(() -> new IllegalArgumentException("unknown currency: '" + key + "'"));
  }

  /** The currency a player typed, ignoring case; empty when there is none by that name. */
  public static Optional<CurrencyId> parse(String key) {
    var wanted = key.toLowerCase(Locale.ROOT);
    if (wanted.equals("rwf_credits")) return Optional.of(SND_CREDITS);
    return Arrays.stream(values()).filter(currency -> currency.key.equals(wanted)).findFirst();
  }
}
