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
  CRYSTALS("crystals", false),

  /** Search and Destroy credits, earned and spent only in that game. */
  SND_CREDITS("snd_credits", false),

  /** Vigil Embers (VE), Winter Vigil's seasonal currency. */
  VIGIL_EMBERS("vigil_embers", true),

  /** Frost Marks (FM), Deep Freeze's seasonal currency. */
  FROST_MARKS("frost_marks", true),

  /** Heart Charms (HC), Heartstorm's seasonal currency. */
  HEART_CHARMS("heart_charms", true),

  /** Lucky Clovers (LC), Green Gale's seasonal currency. */
  LUCKY_CLOVERS("lucky_clovers", true),

  /** Thaw Blossoms (TB), Thaw Festival's seasonal currency. */
  THAW_BLOSSOMS("thaw_blossoms", true),

  /** Bloom Petals (BP), Bloomstorm's seasonal currency. */
  BLOOM_PETALS("bloom_petals", true),

  /** Sun Motes (SM), Solstice's seasonal currency. */
  SUN_MOTES("sun_motes", true),

  /** Skyfire Sparks (SS), Skyfire's seasonal currency. */
  SKYFIRE_SPARKS("skyfire_sparks", true),

  /** Tide Pearls (TP), Deepwater Derby's seasonal currency. */
  TIDE_PEARLS("tide_pearls", true),

  /** Harvest Sheaves (HS), Harvest Moon's seasonal currency. */
  HARVEST_SHEAVES("harvest_sheaves", true),

  /** Lantern Sweets (LS), Stormnight's seasonal currency. */
  LANTERN_SWEETS("lantern_sweets", true),

  /** Hearth Crumbs (HK), Hearthfeast's seasonal currency. */
  HEARTH_CRUMBS("hearth_crumbs", true);

  private final String key;
  private final boolean seasonal;

  CurrencyId(String key, boolean seasonal) {
    this.key = key;
    this.seasonal = seasonal;
  }

  /** The stable key stored in the database and written in {@code economy.yml} and commands. */
  public String key() {
    return key;
  }

  /** Whether this currency belongs to an annual seasonal event rather than core survival/games. */
  public boolean seasonal() {
    return seasonal;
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
