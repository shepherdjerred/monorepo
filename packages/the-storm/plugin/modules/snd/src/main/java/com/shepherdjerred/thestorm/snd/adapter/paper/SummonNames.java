package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** Colored names of summoned killstreak allies. */
final class SummonNames {
  private SummonNames() {}

  static Component wolf(Player owner, TeamColor team) {
    return Component.text(SndCopy.killstreakWolfName(owner.getName()), Scoreboards.color(team));
  }

  static Component golem(Player owner, TeamColor team) {
    return Component.text(SndCopy.killstreakGolemName(owner.getName()), Scoreboards.color(team));
  }
}
