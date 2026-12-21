package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.quests.app.QuestHooks;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.shops.app.Holdings;
import com.shepherdjerred.thestorm.shops.app.ShopSpecialOffers;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.titles.app.TitleGrants;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/**
 * Registers all {@code storm:*} special catalog offers (Storm Shards, Crystal exchanges, exclusive
 * Titles, Spellbooks, Spell Scrolls, and interactive Seasonal Keepsakes) with {@link
 * ShopSpecialOffers}, and registers seasonal custom quest actions (such as {@code give_shards})
 * with {@link QuestHooks}.
 */
final class SeasonalShopOffers {

  private SeasonalShopOffers() {}

  static void install(ModuleContext context, SeasonalItemsListener items) {
    installQuestHooks(context);
    context
        .services()
        .find(ShopSpecialOffers.class)
        .ifPresent(offers -> registerShopOffers(context, offers, items));
  }

  private static void installQuestHooks(ModuleContext context) {
    var hooks = context.services().find(QuestHooks.class);
    var shards = context.services().find(StormShards.class);
    if (hooks.isEmpty() || shards.isEmpty()) {
      return;
    }
    var stormShards = shards.orElseThrow();
    hooks
        .orElseThrow()
        .onAction("give_shards", (player, argument) -> grantShards(player, stormShards, argument));
  }

  private static void grantShards(Player player, StormShards stormShards, String argument) {
    var amount = Integer.parseInt(argument.trim());
    if (amount <= 0) {
      throw new IllegalArgumentException("give_shards amount must be positive: " + argument);
    }
    var stack = stormShards.create(amount);
    for (var overflow : player.getInventory().addItem(stack).values()) {
      player.getWorld().dropItemNaturally(player.getEyeLocation(), overflow);
    }
  }

  private static void registerShopOffers(
      ModuleContext context, ShopSpecialOffers offers, SeasonalItemsListener items) {
    var services = context.services();
    var server = context.plugin().getServer();
    var logger = context.logger();
    services
        .find(StormShards.class)
        .ifPresent(stormShards ->
            offers.register(
                "storm:shard",
                key ->
                    key.equals("storm:shard")
                        ? Optional.of(shardOffer(stormShards))
                        : Optional.empty()));
    services
        .find(Wallets.class)
        .ifPresent(wallet ->
            offers.register(
                "storm:crystals",
                key ->
                    key.equals("storm:crystals")
                        ? Optional.of(crystalsOffer(wallet, logger))
                        : Optional.empty()));
    services
        .find(TitleGrants.class)
        .ifPresent(titleGrants ->
            offers.register(
                "storm:title:",
                key -> titleOffer(key.substring("storm:title:".length()), titleGrants, logger)));
    services
        .find(SpellScrolls.class)
        .ifPresent(spellScrolls -> {
          offers.register(
              "storm:spellbook:",
              key ->
                  spellbookOffer(key.substring("storm:spellbook:".length()), spellScrolls, server));
          offers.register(
              "storm:scroll:",
              key -> scrollOffer(key.substring("storm:scroll:".length()), spellScrolls));
        });
    offers.register(
        "storm:keepsake:", key -> keepsakeOffer(key.substring("storm:keepsake:".length()), items));
    offers.validateCatalogKeys();
  }

  private static ShopSpecialOffers.Offer shardOffer(StormShards shards) {
    return new ShopSpecialOffers.Offer() {
      @Override
      public String displayName() {
        return "Storm Shard";
      }

      @Override
      public ItemStack icon(int quantity) {
        return shards.create(Math.min(quantity, 64));
      }

      @Override
      public Holdings customerHoldings(Player player) {
        return ShopSpecialOffers.itemHoldings(player, shards.create(1), shards::create);
      }
    };
  }

  private static ShopSpecialOffers.Offer crystalsOffer(Wallets wallets, ComponentLogger logger) {
    return new ShopSpecialOffers.Offer() {
      @Override
      public String displayName() {
        return "Crystals";
      }

      @Override
      public ItemStack icon(int quantity) {
        return ItemStack.of(Material.AMETHYST_SHARD, Math.min(quantity, 64));
      }

      @Override
      public Holdings customerHoldings(Player player) {
        var playerId = player.getUniqueId();
        return ShopSpecialOffers.digitalHoldings(quantity ->
            wallets
                .transfer(
                    new AccountId.Server(),
                    new AccountId.Player(playerId),
                    Money.crystals(quantity),
                    "seasonal shop crystal exchange")
                .handle((result, failure) -> {
                  if (failure != null) {
                    logger.error(
                        "Failed to grant {} crystals from seasonal shop to {}",
                        quantity,
                        playerId,
                        failure);
                    return Optional.of("Could not deliver Crystals; your payment was refunded.");
                  }
                  if (result instanceof Result.Err<Receipt, EconomyError>(var error)) {
                    logger.error(
                        "Crystal exchange refused for {} ({}): {}", playerId, quantity, error);
                    return Optional.of("Could not deliver Crystals; your payment was refunded.");
                  }
                  return Optional.empty();
                }));
      }
    };
  }

  private static Optional<ShopSpecialOffers.Offer> titleOffer(
      String titleId, TitleGrants titles, ComponentLogger logger) {
    if (!titles.grantable(titleId)) {
      return Optional.empty();
    }
    var pretty = SeasonalText.named(titleId);
    return Optional.of(
        new ShopSpecialOffers.Offer() {
          @Override
          public String displayName() {
            return pretty + " Title";
          }

          @Override
          public ItemStack icon(int quantity) {
            return ItemStack.of(Material.NAME_TAG, 1);
          }

          @Override
          public boolean singleLot() {
            return true;
          }

          @Override
          public CompletableFuture<Optional<String>> checkEligibility(UUID player) {
            return titles
                .granted(player)
                .thenApply(owned ->
                    owned.contains(titleId)
                        ? Optional.of(SeasonalCopy.offerAlreadyOwnedTitle(pretty))
                        : Optional.empty());
          }

          @Override
          public Holdings customerHoldings(Player player) {
            var playerId = player.getUniqueId();
            return ShopSpecialOffers.digitalHoldings(ignored ->
                titles
                    .grant(playerId, titleId, "seasonal shop")
                    .handle((granted, failure) -> {
                      if (failure != null) {
                        logger.error(
                            "Failed to grant seasonal shop title {} to {}",
                            titleId,
                            playerId,
                            failure);
                        return Optional.of(
                            "Could not grant title " + pretty + "; your payment was refunded.");
                      }
                      if (!Boolean.TRUE.equals(granted)) {
                        return Optional.of(SeasonalCopy.offerAlreadyOwnedTitle(pretty));
                      }
                      return Optional.empty();
                    }));
          }
        });
  }

  private static Optional<ShopSpecialOffers.Offer> spellbookOffer(
      String spellId, SpellScrolls scrolls, Server server) {
    if (!scrolls.discoverableSpellIds().contains(spellId)) {
      return Optional.empty();
    }
    var pretty = SeasonalText.named(spellId);
    var template = scrolls.book(spellId, 1).orElseThrow();
    return Optional.of(
        new ShopSpecialOffers.Offer() {
          @Override
          public String displayName() {
            return pretty + " Spellbook";
          }

          @Override
          public ItemStack icon(int quantity) {
            return template.clone();
          }

          @Override
          public boolean singleLot() {
            return true;
          }

          @Override
          public CompletableFuture<Optional<String>> checkEligibility(UUID player) {
            var online = server.getPlayer(player);
            if (online != null && online.hasPermission(SpellScrolls.learnedPermission(spellId))) {
              return CompletableFuture.completedFuture(
                  Optional.of(SeasonalCopy.offerAlreadyLearnedSpell(pretty)));
            }
            return CompletableFuture.completedFuture(Optional.empty());
          }

          @Override
          public Holdings customerHoldings(Player player) {
            return ShopSpecialOffers.itemHoldings(
                player, template, amount -> scrolls.book(spellId, amount).orElseThrow());
          }
        });
  }

  private static Optional<ShopSpecialOffers.Offer> scrollOffer(
      String spellId, SpellScrolls scrolls) {
    if (!scrolls.spellIds().contains(spellId)) {
      return Optional.empty();
    }
    var pretty = SeasonalText.named(spellId);
    var template = scrolls.scroll(spellId, 1).orElseThrow();
    return Optional.of(
        new ShopSpecialOffers.Offer() {
          @Override
          public String displayName() {
            return pretty + " Scroll";
          }

          @Override
          public ItemStack icon(int quantity) {
            return scrolls
                .scroll(spellId, Math.min(quantity, template.getMaxStackSize()))
                .orElseThrow();
          }

          @Override
          public Holdings customerHoldings(Player player) {
            return ShopSpecialOffers.itemHoldings(
                player, template, amount -> scrolls.scroll(spellId, amount).orElseThrow());
          }
        });
  }

  private static Optional<ShopSpecialOffers.Offer> keepsakeOffer(
      String keepsakeId, SeasonalItemsListener items) {
    var spec = SeasonalItemsListener.spec(keepsakeId);
    if (spec.isEmpty()) {
      return Optional.empty();
    }
    var resolved = spec.orElseThrow();
    var template = items.createItem(keepsakeId, 1);
    return Optional.of(
        new ShopSpecialOffers.Offer() {
          @Override
          public String displayName() {
            return resolved.displayName();
          }

          @Override
          public ItemStack icon(int quantity) {
            return items.createItem(keepsakeId, Math.min(quantity, template.getMaxStackSize()));
          }

          @Override
          public boolean singleLot() {
            return resolved.singleLot();
          }

          @Override
          public Holdings customerHoldings(Player player) {
            return ShopSpecialOffers.itemHoldings(
                player, template, amount -> items.createItem(keepsakeId, amount));
          }
        });
  }
}
