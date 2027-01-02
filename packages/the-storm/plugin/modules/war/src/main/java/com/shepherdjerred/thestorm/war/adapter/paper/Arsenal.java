package com.shepherdjerred.thestorm.war.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import com.shepherdjerred.thestorm.war.domain.WarCopy;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** One war's unusual weapons, and what happens when somebody uses one. */
final class Arsenal {

  private static final int WOLVES_PER_CALL = 3;
  private static final int TICKS = 20;

  private final Setup setup;
  private final Tags tags;
  private final Ranks ranks;
  private final Turrets turrets;
  private final Beasts beasts;
  private final Blasts blasts;
  private final Engineers engineers;

  Arsenal(Setup setup, Ranks ranks, BattleBots.Battle battle) {
    var rules = setup.config().arms();
    this.setup = setup;
    this.tags = setup.kits().tags();
    this.ranks = ranks;
    var works = new Works(setup.site().plot()::covers, battle);
    turrets = new Turrets(rules.turret(), ranks, tags, works);
    beasts = new Beasts(rules.beasts(), ranks, battle);
    engineers = new Engineers(ranks, turrets, works);
    blasts = new Blasts(rules.explosives(), ranks, turrets, tags);
  }

  Turrets turrets() {
    return turrets;
  }

  Beasts beasts() {
    return beasts;
  }

  Engineers engineers() {
    return engineers;
  }

  Blasts blasts() {
    return blasts;
  }

  /** {@code player} right clicked with {@code item}; true when it was one of these weapons. */
  boolean use(Player player, @Nullable ItemStack item, @Nullable Location at) {
    var arm = tags.arm(item).filter(kind -> kind != Arm.BOMB_BOW);
    var side = ranks.side(player.getUniqueId());
    if (arm.isEmpty() || side.isEmpty() || item == null) return false;
    if (arm.orElseThrow() == Arm.SATCHEL) toss(player, side.orElseThrow(), item);
    else if (use(arm.orElseThrow(), player, side.orElseThrow(), at)) item.subtract();
    return true;
  }

  private void toss(Player player, Side side, ItemStack satchel) {
    if (player.hasCooldown(satchel) || !pay(player, 1)) return;
    blasts.toss(player, side);
    player.setCooldown(satchel, ticks(explosives().satchel().seconds()));
  }

  /**
   * Takes what something of potency {@code times} costs; false when {@code player} has too little.
   */
  private boolean pay(Player player, int times) {
    var tnt = explosives().tnt();
    // Only plain TNT: the satchel itself is not for blowing up.
    var plain = new ItemStack(Material.TNT);
    var carried =
        player.getInventory().all(Material.TNT).values().stream()
            .filter(plain::isSimilar)
            .mapToInt(ItemStack::getAmount)
            .sum();
    var price = tnt.take(carried, times);
    if (price.isEmpty()) {
      var cost = String.valueOf(tnt.cost(times));
      player.sendMessage(HouseStyle.error(WarCopy.label(), Component.text(WarCopy.armNoTnt(cost))));
      return false;
    }
    if (price.orElseThrow() > 0) {
      player.getInventory().removeItem(new ItemStack(Material.TNT, price.orElseThrow()));
    }
    return true;
  }

  private static int ticks(double seconds) {
    return (int) Math.round(seconds * TICKS);
  }

  /** Uses an arm that is gone once used; false when it could not be. */
  private boolean use(Arm arm, Player player, Side side, @Nullable Location at) {
    return switch (arm) {
      case BOMB_BOW, SATCHEL -> false;
      case TURRET -> at != null && build(player, side, at.clone().add(0, 0.1, 0).getBlock());
      case GOLEM -> at != null && call(BattleBots.Beast.GOLEM, 1, player, at);
      case WOLVES ->
          call(
              BattleBots.Beast.WOLF, WOLVES_PER_CALL, player, requireNonNull(player.getLocation()));
    };
  }

  private boolean build(Player player, Side side, Block block) {
    if (turrets.allows(block)) return turrets.place(side, block);
    player.sendMessage(HouseStyle.error(WarCopy.label(), Component.text(WarCopy.armOutside())));
    return false;
  }

  private boolean call(BattleBots.Beast kind, int number, Player player, Location at) {
    var side = ranks.side(player.getUniqueId()).orElseThrow();
    var came = 0;
    for (var n = 0; n < number; n++) if (beasts.call(kind, side, at, player)) came++;
    if (came == 0) {
      player.sendMessage(HouseStyle.error(WarCopy.label(), Component.text(WarCopy.armFull())));
    }
    return came > 0;
  }

  /** Sets the Bomb Bow in {@code player}'s hand to its next potency; false for anything else. */
  boolean adjust(Player player) {
    var bow = player.getInventory().getItemInMainHand();
    if (tags.arm(bow).filter(Arm.BOMB_BOW::equals).isEmpty()) return false;
    var potencies = rules().potencies();
    var level = (tags.level(bow) + 1) % potencies.size();
    player.getInventory().setItemInMainHand(tags.bow(level, potencies.get(level)));
    player.playSound(player, Sound.UI_BUTTON_CLICK, 0.5F, 1 + level * 0.3F);
    return true;
  }

  private WarConfig.Explosives explosives() {
    return setup.config().arms().explosives();
  }

  private WarConfig.BombBow rules() {
    return explosives().bombBow();
  }

  /**
   * {@code player} shoots {@code arrow} from {@code bow}; false when it is a Bomb Bow and they are
   * out of TNT for it.
   */
  boolean shot(Player player, @Nullable ItemStack bow, Entity arrow) {
    if (bow == null || tags.arm(bow).filter(Arm.BOMB_BOW::equals).isEmpty()) return true;
    var level = tags.level(bow);
    if (!pay(player, rules().potencies().get(level).times())) return false;
    tags.bomb(arrow, level);
    player.setCooldown(bow, ticks(rules().seconds()));
    return true;
  }

  /**
   * An automaton shot {@code arrow}. Now and then it is a bomb, unless where it is headed has more
   * of the automaton's own side than enemies.
   */
  void loosed(Projectile arrow, LivingEntity archer) {
    if (setup.context().random().nextInt(rules().automatonEvery()) != 0) return;
    if (blasts.worthFiring(arrow, archer, rules().potencies().getFirst().power())) {
      tags.bomb(arrow, 0);
    }
  }

  void landed(Entity arrow, Entity shooter) {
    tags.bomb(arrow).ifPresent(level -> blasts.land(arrow, shooter, level));
  }
}
