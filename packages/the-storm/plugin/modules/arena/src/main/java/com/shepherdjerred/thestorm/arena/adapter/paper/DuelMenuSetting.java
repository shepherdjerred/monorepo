package com.shepherdjerred.thestorm.arena.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import java.util.List;
import java.util.Locale;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;

/** The command and the inventory cycle through the same legal values for each rule. */
enum DuelMenuSetting {
  SIZE(28, Material.TOTEM_OF_UNDYING, ArenaCopy.duelMenuSize()),
  GEAR(29, Material.IRON_CHESTPLATE, ArenaCopy.duelMenuGear()),
  KIT(31, Material.IRON_SWORD, ArenaCopy.duelMenuKit()),
  VISIBILITY(30, Material.TRIPWIRE_HOOK, ArenaCopy.duelMenuVisibility()),
  WINS(32, Material.GOLD_INGOT, ArenaCopy.duelMenuWins()),
  LIVES(33, Material.GOLDEN_APPLE, ArenaCopy.duelMenuLives()),
  MINUTES(34, Material.CLOCK, ArenaCopy.duelMenuMinutes()),
  FRIENDLYFIRE(37, Material.CROSSBOW, ArenaCopy.duelMenuFriendlyfire()),
  REGEN(38, Material.GLISTERING_MELON_SLICE, ArenaCopy.duelMenuRegen()),
  RESPAWN(40, Material.RESPAWN_ANCHOR, ArenaCopy.duelMenuRespawn()),
  SKILLS(42, Material.EXPERIENCE_BOTTLE, ArenaCopy.duelMenuSkills()),
  SPELLS(43, Material.ENCHANTED_BOOK, ArenaCopy.duelMenuSpells());

  final int slot;
  final Material icon;
  final String label;

  DuelMenuSetting(int slot, Material icon, String label) {
    this.slot = slot;
    this.icon = icon;
    this.label = label;
  }

  String key() {
    return name().toLowerCase(Locale.ROOT);
  }

  boolean locked(DuelRules rules) {
    return this == KIT
        ? rules.gear() != Duel.Gear.FAIR
        : (this == SKILLS || this == SPELLS) && rules.gear() != Duel.Gear.BYO;
  }

  List<String> choices() {
    return requireNonNull(DuelRules.options().get(key()));
  }

  String next(DuelRules rules, boolean backwards) {
    if (this == GEAR && rules.gear() == Duel.Gear.CUSTOM) return backwards ? "byo" : "fair";
    var options = choices();
    var index = options.indexOf(value(rules));
    if (index < 0) throw new IllegalStateException("Unsupported duel rule: " + key());
    return options.get(Math.floorMod(index + (backwards ? -1 : 1), options.size()));
  }

  private String value(DuelRules rules) {
    return switch (this) {
      case SIZE -> DuelCommands.sizeName(rules.size());
      case GEAR -> rules.gear().name().toLowerCase(Locale.ROOT);
      case KIT -> rules.kit().id();
      case VISIBILITY -> rules.visibility().name().toLowerCase(Locale.ROOT);
      case WINS -> Integer.toString(rules.wins());
      case LIVES -> Integer.toString(rules.lives());
      case MINUTES -> Integer.toString(rules.minutes());
      case RESPAWN -> Integer.toString(rules.respawnSeconds());
      case FRIENDLYFIRE -> toggle(rules.friendlyFire());
      case REGEN -> toggle(rules.regeneration());
      case SKILLS -> toggle(rules.skills());
      case SPELLS -> toggle(rules.spells());
    };
  }

  private static String toggle(boolean enabled) {
    return enabled ? "on" : "off";
  }

  String display(DuelRules rules) {
    if (this == KIT)
      return locked(rules) ? ArenaCopy.duelMenuKitLocked() : FairEquipment.label(rules.kit());
    var raw = value(rules);
    return switch (raw) {
      case "fair" -> ArenaCopy.duelMenuGearFair();
      case "byo" -> ArenaCopy.duelMenuGearByo();
      case "custom" -> ArenaCopy.wizardCustom();
      case "public" -> ArenaCopy.duelMenuPublic();
      case "private" -> ArenaCopy.duelMenuPrivate();
      case "on" -> ArenaCopy.duelMenuEnabled();
      case "off" -> ArenaCopy.duelMenuInactive();
      default -> raw;
    };
  }

  String summary(DuelRules rules) {
    return ArenaCopy.duelMenuSetting(label, display(rules));
  }

  void showChange(PaperContext context, Duel match) {
    var notice =
        Component.text(ArenaCopy.duelChanged(label, display(match.rules())), HouseStyle.BRAND);
    for (var id : match.players().keySet()) {
      var member = context.server().getPlayer(id);
      if (member != null && DuelMenu.shown(member.getOpenInventory()) == null) {
        context.hud().actionBars().show(member, ActionBarChannel.Source.ARENA_HINT, notice);
      }
    }
  }
}
