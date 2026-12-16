package com.shepherdjerred.thestorm.shops.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.shops.app.ServerShops;
import com.shepherdjerred.thestorm.shops.app.ShopRegistry;
import com.shepherdjerred.thestorm.shops.domain.ShopsCopy;
import com.shepherdjerred.thestorm.shops.domain.shop.ShopLimits;
import com.shepherdjerred.thestorm.shops.domain.shop.ShopOwner;
import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Arrays;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Material;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * {@code /shop}: how many chest shops you own and may own; admins also see every closed admin shop.
 * {@code /shop <catalog>} opens an active seasonal catalog. Operators may also open regular NPC
 * catalogs without their NPC for testing.
 */
final class ShopCommand {

  private static final String CATALOG = "catalog";

  private static final String ITEM = "item";

  /** The shops, notices and limits a command needs. */
  record Wiring(
      ServerShops serverShops,
      ShopRegistry registry,
      ShopLimits limits,
      OwnerNoticesListener notices,
      ShopBlocks blocks,
      String adminShopLabel,
      ShopAccess access) {}

  private final ServerShops serverShops;
  private final ShopRegistry registry;
  private final ShopLimits limits;
  private final OwnerNoticesListener notices;
  private final ShopBlocks blocks;
  private final String adminShopLabel;
  private final ShopAccess access;

  ShopCommand(Wiring wiring) {
    this.serverShops = wiring.serverShops();
    this.registry = wiring.registry();
    this.limits = wiring.limits();
    this.notices = wiring.notices();
    this.blocks = wiring.blocks();
    this.adminShopLabel = wiring.adminShopLabel();
    this.access = wiring.access();
  }

  void register(CommandRegistrar commands) {
    commands.register(node());
    commands.register(itemInfoCommand());
    commands.register(
        Commands.literal("shopinfo")
            .executes(context -> info(context.getSource().getSender()))
            .build());
  }

  LiteralCommandNode<CommandSourceStack> node() {
    return Commands.literal("shop")
        .executes(context -> status(context.getSource().getSender()))
        .then(
            Commands.literal("toggle").executes(context -> toggle(context.getSource().getSender())))
        .then(Commands.literal("info").executes(context -> info(context.getSource().getSender())))
        .then(
            Commands.literal("access").executes(context -> access(context.getSource().getSender())))
        .then(
            Commands.literal("iteminfo")
                .executes(context -> heldItem(context.getSource().getSender()))
                .then(
                    Commands.argument(ITEM, word())
                        .suggests((context, builder) -> suggestItems(builder))
                        .executes(context ->
                            namedItem(context.getSource().getSender(), getString(context, ITEM)))))
        .then(
            Commands.argument(CATALOG, word())
                .requires(source ->
                    source.getSender() instanceof Player
                        || source.getSender().hasPermission(ShopsPermissions.OPEN_CATALOG))
                .suggests((context, builder) -> {
                  var prefix = builder.getRemainingLowerCase();
                  catalogIds(context.getSource().getSender()).stream()
                      .filter(id -> id.toLowerCase(Locale.ROOT).startsWith(prefix))
                      .sorted()
                      .forEach(builder::suggest);
                  return builder.buildFuture();
                })
                .executes(
                    context -> open(context.getSource().getSender(), getString(context, CATALOG))))
        .build();
  }

  private Set<String> catalogIds(CommandSender sender) {
    return sender.hasPermission(ShopsPermissions.OPEN_CATALOG)
        ? serverShops.catalogIds()
        : serverShops.openSeasonalCatalogIds();
  }

  private int status(CommandSender sender) {
    if (!registry.isReady()) {
      sender.sendMessage(Replies.error(ShopsCopy.errorStillLoading()));
      return 0;
    }
    if (!(sender instanceof Player player)) {
      sender.sendMessage(Replies.error(ShopsCopy.commandOnlyPlayersOwn()));
      return 0;
    }
    var level = ShopsPermissions.shopkeeperLevel(player);
    var owned = registry.ownedBy(player.getUniqueId());
    player.sendMessage(
        Replies.info(
            level == 0
                ? ShopsCopy.commandStatusUntrained(owned)
                : ShopsCopy.commandStatusTrained(owned, limits.allowed(level), level)));
    if (player.hasPermission(ShopsPermissions.OPEN_CATALOG)) {
      registry
          .closed()
          .forEach((id, why) ->
              registry
                  .byId(id)
                  .ifPresent(shop ->
                      player.sendMessage(
                          Replies.error(
                              ShopsCopy.adminClosedShop(
                                  id, shop.sign().x(), shop.sign().y(), shop.sign().z(), why)))));
    }
    return Command.SINGLE_SUCCESS;
  }

  private LiteralCommandNode<CommandSourceStack> itemInfoCommand() {
    return Commands.literal("iteminfo")
        .executes(context -> heldItem(context.getSource().getSender()))
        .then(
            Commands.argument(ITEM, word())
                .suggests((context, builder) -> suggestItems(builder))
                .executes(context ->
                    namedItem(context.getSource().getSender(), getString(context, ITEM))))
        .build();
  }

  private static CompletableFuture<Suggestions> suggestItems(SuggestionsBuilder builder) {
    var prefix = builder.getRemainingLowerCase();
    Arrays.stream(Material.values())
        .filter(material -> !material.isLegacy() && material.isItem())
        .map(material -> material.name().toLowerCase(Locale.ROOT))
        .filter(name -> name.startsWith(prefix))
        .sorted()
        .forEach(builder::suggest);
    return builder.buildFuture();
  }

  private int toggle(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(Replies.error(ShopsCopy.commandOnlyPlayersToggle()));
      return 0;
    }
    notices.toggle(player.getUniqueId());
    return Command.SINGLE_SUCCESS;
  }

  private int access(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(Replies.error(ShopsCopy.commandOnlyPlayersAccess()));
      return 0;
    }
    var on = this.access.toggle(player.getUniqueId());
    player.sendMessage(
        Replies.info(on ? ShopsCopy.commandAccessEnabled() : ShopsCopy.commandAccessDisabled()));
    return Command.SINGLE_SUCCESS;
  }

  private int info(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(Replies.error(ShopsCopy.commandOnlyPlayersInfo()));
      return 0;
    }
    var block = player.getTargetBlockExact(5, FluidCollisionMode.NEVER);
    if (block == null) {
      player.sendMessage(Replies.error(ShopsCopy.commandLookAtSign()));
      return 0;
    }
    var shop = blocks.shopAtSign(block);
    if (shop.isEmpty()) {
      player.sendMessage(Replies.error(ShopsCopy.commandNotAShop()));
      return 0;
    }
    var found = shop.orElseThrow();
    player.sendMessage(Replies.info(describe(found)));
    found
        .item()
        .filter(com.shepherdjerred.thestorm.shops.domain.shop.ItemFingerprint::bundleDeal)
        .ifPresent(bundle -> {
          for (var item : new ItemTemplates().bundleItems(bundle)) {
            player.sendMessage(
                net.kyori.adventure.text.Component.text(
                        ShopsCopy.commandBundleItemPrefix(item.getAmount()))
                    .append(item.displayName())
                    .hoverEvent(item.asHoverEvent()));
          }
        });
    return Command.SINGLE_SUCCESS;
  }

  private int heldItem(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(Replies.error(ShopsCopy.commandIteminfoNameItem()));
      return 0;
    }
    var held = player.getInventory().getItemInMainHand();
    if (held.getType().isAir()) {
      player.sendMessage(Replies.error(ShopsCopy.commandIteminfoHoldOrName()));
      return 0;
    }
    return tellItem(player, held.getType());
  }

  private int namedItem(CommandSender sender, String name) {
    var material = ItemTemplates.item(name);
    if (material.isEmpty()) {
      sender.sendMessage(Replies.error(ShopsCopy.commandUnknownItem(name)));
      return 0;
    }
    if (sender instanceof Player player) {
      return tellItem(player, material.orElseThrow());
    }
    sender.sendMessage(Replies.info(describeItem(material.orElseThrow())));
    return Command.SINGLE_SUCCESS;
  }

  private int tellItem(Player player, Material material) {
    player.sendMessage(Replies.info(describeItem(material)));
    return Command.SINGLE_SUCCESS;
  }

  private static String describeItem(Material material) {
    var name = material.name().toLowerCase(java.util.Locale.ROOT);
    var max = material.getMaxStackSize();
    return material.isBlock()
        ? ShopsCopy.commandItemStacksPlaceable(name, max)
        : ShopsCopy.commandItemStacks(name, max);
  }

  private String describe(SignShop shop) {
    var owner =
        switch (shop.owner()) {
          case ShopOwner.Player(_, var name) -> name;
          case ShopOwner.Town(_, var name) -> name;
          case ShopOwner.Admin(_) -> adminShopLabel;
        };
    var item =
        shop.item()
            .map(found -> found.material().toLowerCase(java.util.Locale.ROOT))
            .orElseGet(ShopsCopy::commandInfoItemUnset);
    var buy =
        shop.prices()
            .buy()
            .map(price -> Long.toString(price.crystals()))
            .orElseGet(ShopsCopy::commandInfoPriceNone);
    var sell =
        shop.prices()
            .sell()
            .map(price -> Long.toString(price.crystals()))
            .orElseGet(ShopsCopy::commandInfoPriceNone);
    return ShopsCopy.commandInfoDescribe(owner, shop.quantity(), item, buy, sell);
  }

  private int open(CommandSender sender, String catalog) {
    if (!registry.isReady()) {
      sender.sendMessage(Replies.error(ShopsCopy.errorStillLoading()));
      return 0;
    }
    if (!(sender instanceof Player player)) {
      sender.sendMessage(Replies.error(ShopsCopy.adminOnlyPlayersOpen()));
      return 0;
    }
    var accessible = catalogIds(player);
    if (!accessible.contains(catalog)) {
      player.sendMessage(
          Replies.error(
              player.hasPermission(ShopsPermissions.OPEN_CATALOG)
                  ? ShopsCopy.adminNoSuchCatalog(
                      catalog, String.join(", ", accessible.stream().sorted().toList()))
                  : ShopsCopy.adminNoSuchSeasonalCatalog(catalog)));
      return 0;
    }
    serverShops.open(player, catalog);
    return Command.SINGLE_SUCCESS;
  }
}
