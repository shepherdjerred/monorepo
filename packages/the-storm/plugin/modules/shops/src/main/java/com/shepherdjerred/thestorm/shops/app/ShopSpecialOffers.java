package com.shepherdjerred.thestorm.shops.app;

import com.shepherdjerred.thestorm.shops.domain.trade.Stockpile;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.IntFunction;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * Registry for non-vanilla catalog offers keyed as {@code storm:<kind>[:<id>]} (for example Storm
 * Shards, Crystal exchanges, Titles, Spell Scrolls, and commemorative keepsake items).
 *
 * <p>Modules that enable after {@code shops} register handlers here; every {@code storm:*} entry in
 * loaded catalogs must have a matching handler before trading.
 */
public final class ShopSpecialOffers {

  /** A resolved special catalog offer. */
  public interface Offer {

    /** Human-readable name shown on buttons and in chat receipts (e.g. {@code "Storm Shard"}). */
    String displayName();

    /** Icon item shown in the Paper dialog (stack size clamped to max stack). */
    ItemStack icon(int quantity);

    /** Whether purchases are restricted to a single lot (e.g. permanent titles). */
    default boolean singleLot() {
      return false;
    }

    /**
     * Optional pre-purchase refusal check (for example rejecting a title the player already owns)
     * run before charging the customer. Empty means the player may buy.
     */
    default CompletableFuture<Optional<String>> checkEligibility(UUID player) {
      return CompletableFuture.completedFuture(Optional.empty());
    }

    /**
     * Holdings implementation used by {@link TradeEngine} to check room and deliver {@code
     * quantity} units on the main thread after payment succeeds.
     */
    Holdings customerHoldings(Player player);
  }

  /** Resolves a key (such as {@code storm:title:hearthbearer}) into an {@link Offer}. */
  @FunctionalInterface
  public interface Resolver {
    Optional<Offer> resolve(String key);
  }

  private final Map<String, Resolver> resolvers = new ConcurrentHashMap<>();
  private volatile List<String> catalogKeys = List.of();

  /**
   * Records all {@code storm:*} item keys loaded across NPC catalogs for post-enable validation.
   */
  public void recordCatalogKeys(List<String> keys) {
    this.catalogKeys = keys.stream().filter(key -> key.startsWith("storm:")).distinct().toList();
  }

  /** Registers a resolver for keys with the given {@code prefix} (e.g. {@code "storm:title:"}). */
  public void register(String prefix, Resolver resolver) {
    if (resolvers.putIfAbsent(prefix, resolver) != null) {
      throw new IllegalStateException("duplicate shop special offer prefix: " + prefix);
    }
  }

  /** Resolves {@code key}, or empty if no registered handler recognizes it. */
  public Optional<Offer> resolve(String key) {
    for (var entry : resolvers.entrySet()) {
      if (key.equals(entry.getKey()) || key.startsWith(entry.getKey())) {
        var offer = entry.getValue().resolve(key);
        if (offer.isPresent()) {
          return offer;
        }
      }
    }
    return Optional.empty();
  }

  /** Verifies that every {@code storm:*} key loaded across NPC catalogs resolves cleanly. */
  public void validateCatalogKeys() {
    validateKeys(catalogKeys);
  }

  /** Verifies that every {@code storm:*} key in {@code keys} resolves cleanly. */
  public void validateKeys(List<String> keys) {
    var missing =
        keys.stream().filter(key -> key.startsWith("storm:") && resolve(key).isEmpty()).toList();
    if (!missing.isEmpty()) {
      throw new IllegalStateException("unresolved special shop offers: " + missing);
    }
  }

  /**
   * Creates buy-only inventory holdings for a custom non-vanilla item offer (shards, scrolls,
   * keepsakes) without exposing {@link Stockpile} outside the {@code shops} module. Resolves the
   * online player by UUID on every call so a customer who disconnects mid-trade has no room and is
   * refunded cleanly.
   */
  public static Holdings itemHoldings(
      Player player, ItemStack template, IntFunction<ItemStack> stackFactory) {
    var loc = player.getLocation();
    var customer =
        new CustomerRef(player.getServer(), player.getUniqueId(), loc == null ? null : loc.clone());
    return new ItemGrantHoldings(customer, template, stackFactory);
  }

  /**
   * Creates buy-only holdings for purely digital grants (titles, crystal transfers) that need no
   * inventory space and participate asynchronously in {@link TradeEngine} settlement.
   */
  public static Holdings digitalHoldings(
      IntFunction<CompletableFuture<Optional<String>>> onGrantAsync) {
    return new DigitalGrantHoldings(onGrantAsync);
  }

  private record CustomerRef(Server server, UUID playerId, @Nullable Location tradingAt) {
    Optional<Player> onlinePlayer() {
      var live = server.getPlayer(playerId);
      return live != null && live.isOnline() ? Optional.of(live) : Optional.empty();
    }
  }

  private static final class ItemGrantHoldings implements Holdings {
    private final CustomerRef customer;
    private final ItemStack template;
    private final IntFunction<ItemStack> factory;

    ItemGrantHoldings(CustomerRef customer, ItemStack template, IntFunction<ItemStack> factory) {
      this.customer = customer;
      this.template = template;
      this.factory = factory;
    }

    @Override
    public Stockpile stockpile() {
      var live = customer.onlinePlayer();
      if (live.isEmpty()) {
        return new Stockpile(0, 0);
      }
      var maxStack = template.getMaxStackSize();
      int space = 0;
      var contents = live.orElseThrow().getInventory().getStorageContents();
      if (contents != null) {
        for (var slot : contents) {
          if (slot == null || slot.isEmpty()) {
            space += maxStack;
          } else if (slot.isSimilar(template) && slot.getAmount() < maxStack) {
            space += maxStack - slot.getAmount();
          }
        }
      }
      return new Stockpile(0, space);
    }

    @Override
    public void remove(int quantity) {
      throw new UnsupportedOperationException("special shop offers are buy-only");
    }

    @Override
    public void add(int quantity) {
      if (stockpile().space() < quantity) {
        throw new IllegalStateException("not enough room for " + quantity + " special items");
      }
      deliver(quantity, false);
    }

    @Override
    public void addOrDrop(int quantity) {
      deliver(quantity, true);
    }

    private void deliver(int quantity, boolean dropOverflow) {
      var live = customer.onlinePlayer();
      var tradingAt = customer.tradingAt();
      var maxStack = template.getMaxStackSize();
      int remaining = quantity;
      while (remaining > 0) {
        int batch = Math.min(remaining, maxStack);
        var stack = factory.apply(batch);
        if (live.isPresent()) {
          var player = live.orElseThrow();
          var overflow = player.getInventory().addItem(stack);
          if (dropOverflow) {
            overflow
                .values()
                .forEach(
                    item -> player.getWorld().dropItemNaturally(player.getEyeLocation(), item));
          }
        } else if (dropOverflow && tradingAt != null && tradingAt.getWorld() != null) {
          tradingAt.getWorld().dropItemNaturally(tradingAt, stack);
        } else {
          throw new IllegalStateException("customer disconnected before special item delivery");
        }
        remaining -= batch;
      }
    }
  }

  private static final class DigitalGrantHoldings implements Holdings {
    private final IntFunction<CompletableFuture<Optional<String>>> onGrantAsync;

    DigitalGrantHoldings(IntFunction<CompletableFuture<Optional<String>>> onGrantAsync) {
      this.onGrantAsync = onGrantAsync;
    }

    @Override
    public Stockpile stockpile() {
      return Stockpile.UNLIMITED;
    }

    @Override
    public void remove(int quantity) {
      throw new UnsupportedOperationException("special shop offers are buy-only");
    }

    @Override
    public void add(int quantity) {
      throw new UnsupportedOperationException("digital grants must be awaited via addAsync");
    }

    @Override
    public void addOrDrop(int quantity) {
      throw new UnsupportedOperationException("digital grants must be awaited via addAsync");
    }

    @Override
    public CompletableFuture<Optional<String>> addAsync(int quantity) {
      return onGrantAsync.apply(quantity);
    }
  }
}
