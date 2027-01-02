package com.shepherdjerred.thestorm.shards.adapter.paper;

import com.shepherdjerred.thestorm.core.item.CustomItems;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.ui.dialog.DialogText;
import com.shepherdjerred.thestorm.core.ui.dialog.Dialogs;
import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.shards.domain.AltarSky;
import com.shepherdjerred.thestorm.shards.domain.Altars;
import com.shepherdjerred.thestorm.shards.domain.BlockPos;
import com.shepherdjerred.thestorm.shards.domain.ShardsCopy;
import com.shepherdjerred.thestorm.shards.domain.TierRule;
import com.shepherdjerred.thestorm.shards.domain.UpgradeOutcome;
import com.shepherdjerred.thestorm.shards.domain.UpgradeRefusal;
import com.shepherdjerred.thestorm.shards.domain.UpgradeRequest;
import com.shepherdjerred.thestorm.shards.domain.Upgrades;
import java.time.Duration;
import java.util.function.Function;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import net.kyori.adventure.text.minimessage.tag.resolver.TagResolver;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;

/**
 * The windmill ritual: right-click an altar block in the rain while holding gear, and the storm
 * spends shards from your inventory to upgrade it. Risky attempts revalidate their quoted terms
 * before committing.
 */
final class AltarListener implements Listener {

  private static final Duration BOLT_INTERVAL = Duration.ofSeconds(1);

  @FunctionalInterface
  interface Prompt {
    void ask(Player player, DialogText text, Runnable confirm);
  }

  private final Prompt prompt;
  private final Altars altars;
  private final Upgrades upgrades;
  private final Scheduler scheduler;
  private final Function<Block, AltarSky> sky;
  private final ShardKit kit;
  private final ShardUpgrades reachedTiers;

  AltarListener(AltarSetup setup, ShardKit kit) {
    this(setup, kit, new ShardUpgrades());
  }

  AltarListener(AltarSetup setup, ShardKit kit, ShardUpgrades reachedTiers) {
    this(
        setup,
        kit,
        reachedTiers,
        (player, text, confirm) ->
            new Dialogs(player.getServer(), setup.scheduler(), Duration.ofSeconds(20))
                .confirm(player, text, _ -> confirm.run(), _ -> {}));
  }

  AltarListener(AltarSetup setup, ShardKit kit, ShardUpgrades reachedTiers, Prompt prompt) {
    this.prompt = prompt;
    this.altars = setup.altars();
    this.upgrades = setup.upgrades();
    this.scheduler = setup.scheduler();
    this.sky = setup.sky();
    this.kit = kit;
    this.reachedTiers = reachedTiers;
  }

  /**
   * Any right-click on an altar is cancelled, from either hand, so nothing can be placed on it or
   * used through it. Only the main hand attempts an upgrade, at most once per player per cooldown
   * window, claimed before anything is read or spent.
   */
  @EventHandler(priority = EventPriority.HIGH)
  void onInteract(PlayerInteractEvent event) {
    var block = event.getClickedBlock();
    if (event.getAction() != Action.RIGHT_CLICK_BLOCK || block == null || !isAltar(block)) {
      return;
    }
    boolean denied =
        event.useInteractedBlock() == org.bukkit.event.Event.Result.DENY
            || event.useItemInHand() == org.bukkit.event.Event.Result.DENY;
    event.setCancelled(true);
    var player = event.getPlayer();
    if (denied
        || event.getHand() != EquipmentSlot.HAND
        || !eligible(player)
        || !altars.ready(player.getUniqueId(), kit.time().instant())) return;
    var item = player.getInventory().getItemInMainHand();
    if (CustomItems.isCustom(item)
        && (kit.gear().tierOf(item).isEmpty()
            || CustomItems.isRestricted(item)
            || CustomItems.isPersonal(item))) return;
    offer(player, item, block);
  }

  private void offer(Player player, ItemStack item, Block block) {
    var request = request(player, item, block);
    switch (upgrades.quote(request)) {
      case Result.Err<TierRule, UpgradeRefusal>(var refusal) -> refuse(player, refusal);
      case Result.Ok<TierRule, UpgradeRefusal>(var rule) -> {
        if (rule.breakChance() > 0
            || request.current().isPresent()
            || !item.getEnchantments().isEmpty()
            || item.getItemMeta().hasCustomName()) preview(player, item, block, rule);
        else commit(player, block);
      }
    }
  }

  private UpgradeRequest request(Player player, ItemStack item, Block block) {
    return new UpgradeRequest(
        kit.gear().categoryOf(item),
        kit.gear().tierOf(item),
        kit.shards().count(player.getInventory()),
        sky.apply(block).raining());
  }

  private boolean eligible(Player player) {
    return player.isOnline()
        && !player.isDead()
        && player.getGameMode() == org.bukkit.GameMode.SURVIVAL
        && !kit.sealed().isSealed(player.getWorld())
        && !kit.sealed().sessions().occupied(player.getUniqueId())
        && !kit.sealed().sessions().frozen(player.getUniqueId());
  }

  private void preview(Player player, ItemStack item, Block block, TierRule rule) {
    var expected = item.clone();
    var slot = player.getInventory().getHeldItemSlot();
    var revision = kit.sealed().sessions().revision(player.getUniqueId());
    var name = item.getItemMeta().customName();
    var label =
        name == null
            ? item.getType().name()
            : net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText()
                .serialize(name);
    int damage =
        item.getItemMeta() instanceof org.bukkit.inventory.meta.Damageable damaged
            ? damaged.getDamage()
            : 0;
    var description =
        ShardsCopy.upgradeDetail(
            label,
            item.getType().getMaxDurability() - damage,
            item.getType().getMaxDurability(),
            item.getEnchantments());
    var body =
        ShardsCopy.upgradeBody(
            description,
            rule.cost(),
            percent(rule.successChance()),
            percent(rule.failChance()),
            percent(rule.breakChance()));
    prompt.ask(
        player,
        new DialogText(ShardsCopy.upgradeTitle(), body, ShardsCopy.upgradeAccept()),
        () -> {
          if (eligible(player)
              && kit.sealed().sessions().revision(player.getUniqueId()) == revision
              && player.getWorld().equals(block.getWorld())
              && ((org.bukkit.entity.Entity) player)
                      .getLocation()
                      .distanceSquared(block.getLocation().toCenterLocation())
                  <= 36
              && player.getInventory().getHeldItemSlot() == slot
              && expected.equals(player.getInventory().getItemInMainHand())
              && isAltar(block)) {
            commit(player, block);
          }
        });
  }

  private static String percent(double probability) {
    return java.math.BigDecimal.valueOf(probability)
        .movePointRight(2)
        .setScale(4, java.math.RoundingMode.HALF_UP)
        .stripTrailingZeros()
        .toPlainString();
  }

  private void commit(Player player, Block block) {
    var item = player.getInventory().getItemInMainHand();
    var request = request(player, item, block);
    if (!upgrades.quote(request).isOk()
        || !altars.tryAttempt(player.getUniqueId(), kit.time().instant())) return;
    switch (upgrades.attempt(request, kit.random())) {
      case Result.Ok<UpgradeOutcome, UpgradeRefusal>(var outcome) ->
          resolve(player, item, block, outcome);
      case Result.Err<UpgradeOutcome, UpgradeRefusal>(var refusal) -> refuse(player, refusal);
    }
  }

  private boolean isAltar(Block block) {
    var position =
        new BlockPos(
            block.getWorld().getKey().asString(), block.getX(), block.getY(), block.getZ());
    return altars.isAltar(position, block.getType().name());
  }

  private void refuse(Player player, UpgradeRefusal refusal) {
    var messages = kit.text().messages();
    switch (refusal) {
      case UpgradeRefusal.NotUpgradeable() -> kit.text().error(player, messages.notUpgradeable());
      case UpgradeRefusal.AtMaxTier() -> kit.text().error(player, messages.atMaxTier());
      case UpgradeRefusal.NoStorm() -> kit.text().error(player, messages.noStorm());
      case UpgradeRefusal.NotEnoughShards(var tier, var needed, var held) ->
          kit.text()
              .error(
                  player,
                  messages.notEnoughShards(),
                  ShardText.tier(tier),
                  ShardText.number("needed", needed),
                  ShardText.number("held", held));
    }
  }

  private void resolve(Player player, ItemStack item, Block altar, UpgradeOutcome outcome) {
    kit.shards().take(player.getInventory(), outcome.shardsSpent());
    var messages = kit.text().messages();
    var itemName = ShardText.itemName(item);
    var tier = ShardText.tier(outcome.tier());
    var itemMaterial = item.getType().name();
    var toTier = outcome.tier().level();
    var fromTier = toTier - 1;
    var world = altar.getWorld().getName();
    var attemptOutcome =
        switch (outcome) {
          case UpgradeOutcome.Upgraded(var stormTier, _) -> {
            kit.gear().apply(item, stormTier);
            player.getInventory().setItemInMainHand(item);
            kit.text().success(player, messages.upgraded(), itemName, tier);
            strikeLightning(altar, Upgrades.lightningStrikes(stormTier));
            if (upgrades.broadcasts(stormTier)) {
              announce(player, itemName, tier);
            }
            reachedTiers.reached(player.getUniqueId(), stormTier.level());
            yield ShardUpgrades.Outcome.UPGRADED;
          }
          case UpgradeOutcome.Failed _ -> {
            kit.text().error(player, messages.failed(), itemName, tier);
            yield ShardUpgrades.Outcome.FAILED;
          }
          case UpgradeOutcome.Shattered _ -> {
            player.getInventory().setItemInMainHand(null);
            kit.text().error(player, messages.shattered(), itemName, tier);
            strikeLightning(altar, 1);
            yield ShardUpgrades.Outcome.SHATTERED;
          }
        };
    reachedTiers.recordedAttempt(
        new ShardUpgrades.Attempt(
            player.getUniqueId(),
            itemMaterial,
            fromTier,
            toTier,
            attemptOutcome,
            outcome.shardsSpent(),
            world));
  }

  private void announce(Player player, TagResolver itemName, TagResolver tier) {
    player
        .getServer()
        .broadcast(
            HouseStyle.info(
                ShardText.BROADCAST_LABEL,
                ShardText.render(
                    kit.text().messages().broadcast(),
                    Placeholder.unparsed("player", player.getName()),
                    itemName,
                    tier)));
  }

  /** Harmless bolts on the altar, a second apart, like the original windmill. */
  private void strikeLightning(Block altar, int bolts) {
    var location = altar.getLocation().toCenterLocation();
    for (var bolt = 0; bolt < bolts; bolt++) {
      scheduler.runOnMainThreadLater(
          BOLT_INTERVAL.multipliedBy(bolt),
          () -> location.getWorld().strikeLightningEffect(location));
    }
  }
}
