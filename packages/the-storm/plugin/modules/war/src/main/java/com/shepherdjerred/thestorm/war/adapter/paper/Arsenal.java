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
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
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

  Arsenal(Setup setup, Ranks ranks, Blasts.Ground ground, BattleBots.Battle battle) {
    var rules = setup.config().arms();
    this.setup = setup;
    this.tags = ground.tags();
    this.ranks = ranks;
    turrets = new Turrets(rules.turret(), ranks, ground.scars(), tags);
    beasts = new Beasts(rules.beasts(), ranks, battle);
    engineers = new Engineers(ranks, turrets);
    blasts = new Blasts(rules, ranks, turrets, ground);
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
    if (use(arm.orElseThrow(), player, side.orElseThrow(), at)) item.subtract();
    return true;
  }

  private boolean use(Arm arm, Player player, Side side, @Nullable Location at) {
    return switch (arm) {
      case BOMB_BOW -> false;
      case SATCHEL -> {
        blasts.toss(player, side);
        yield true;
      }
      case TURRET -> at != null && turrets.place(side, at.clone().add(0, 0.1, 0).getBlock());
      case GOLEM -> at != null && call(BattleBots.Beast.GOLEM, 1, player, at);
      case WOLVES ->
          call(
              BattleBots.Beast.WOLF, WOLVES_PER_CALL, player, requireNonNull(player.getLocation()));
    };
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

  private WarConfig.BombBow rules() {
    return setup.config().arms().bombBow();
  }

  /**
   * {@code player} shoots {@code arrow} from {@code bow}; false when it is a Bomb Bow and they are
   * out of TNT for it.
   */
  boolean shot(Player player, @Nullable ItemStack bow, Entity arrow) {
    if (bow == null || tags.arm(bow).filter(Arm.BOMB_BOW::equals).isEmpty()) return true;
    var level = tags.level(bow);
    var tnt = rules().potencies().get(level).tnt();
    // Only plain TNT: satchel charges are for throwing.
    if (!player.getInventory().containsAtLeast(new ItemStack(Material.TNT), tnt)) {
      player.sendMessage(
          HouseStyle.error(WarCopy.label(), Component.text(WarCopy.armNoTnt(String.valueOf(tnt)))));
      return false;
    }
    player.getInventory().removeItem(new ItemStack(Material.TNT, tnt));
    tags.bomb(arrow, level);
    player.setCooldown(bow, (int) Math.round(rules().seconds() * TICKS));
    return true;
  }

  /** An automaton shot {@code arrow}; now and then it is a bomb. */
  void loosed(Entity arrow) {
    if (setup.context().random().nextInt(rules().automatonEvery()) == 0) {
      tags.bomb(arrow, 0);
    }
  }

  void landed(Entity arrow, Entity shooter) {
    tags.bomb(arrow).ifPresent(level -> blasts.land(arrow, shooter, level));
  }
}
