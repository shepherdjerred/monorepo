package com.shepherdjerred.thestorm.shops.domain.catalog;

import com.shepherdjerred.thestorm.shops.domain.price.ShopCurrency;
import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * An NPC shop's price list, loaded from {@code plugins/TheStorm/shops/<id>.yml}. The server account
 * is on the other side of every trade, so stock never runs out.
 *
 * @param id a stable lowercase id such as {@code reynolds-supplies}; NPC content refers to it
 * @param name the shop's name, shown as the menu title
 * @param greeting what the shopkeeper says when the menu opens
 * @param currency what every price in the catalog is paid in
 * @param availability {@code always}, or {@code season:<event>} for a shop that opens only while
 *     that seasonal event runs
 * @param entries what the shop trades, in menu order
 */
public record Catalog(
    String id,
    String name,
    String greeting,
    ShopCurrency currency,
    String availability,
    List<CatalogEntry> entries) {

  private static final Pattern ID = Pattern.compile("[a-z0-9]+(?:-[a-z0-9]+)*");
  private static final Pattern EVENT = Pattern.compile("[a-z][a-z0-9_]{0,31}");
  private static final String ALWAYS = "always";
  private static final String SEASON = "season:";

  public Catalog {
    if (!ID.matcher(id).matches()) {
      throw new IllegalArgumentException(
          "id must be lowercase words joined by hyphens, like reynolds-supplies: \"" + id + "\"");
    }
    if (name.isBlank()) {
      throw new IllegalArgumentException("name must not be blank");
    }
    if (greeting.isBlank()) {
      throw new IllegalArgumentException("greeting must not be blank");
    }
    if (!availability.equals(ALWAYS)
        && !(availability.startsWith(SEASON)
            && EVENT.matcher(availability.substring(SEASON.length())).matches())) {
      throw new IllegalArgumentException(
          "availability must be always or season:<event>, like season:winter_vigil: \""
              + availability
              + "\"");
    }
    entries = List.copyOf(entries);
    if (entries.isEmpty()) {
      throw new IllegalArgumentException("a catalog needs at least one entry");
    }
  }

  /** The seasonal event the shop waits for; empty when it is always open. */
  public Optional<String> season() {
    return availability.equals(ALWAYS)
        ? Optional.empty()
        : Optional.of(availability.substring(SEASON.length()));
  }

  /** The entry trading {@code itemKey}, if any. */
  public Optional<CatalogEntry> entry(String itemKey) {
    var key = CatalogEntry.keyOf(itemKey);
    return entries.stream().filter(entry -> entry.itemKey().equals(key)).findFirst();
  }
}
