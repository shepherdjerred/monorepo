package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import org.bukkit.World;

/**
 * What one war is fought with.
 *
 * @param tools what every war shares
 * @param site where it is fought
 * @param bots who provides its automatons
 * @param forces who fights it
 */
record Setup(Tools tools, Site site, BattleBots bots, Forces forces) {

  /** What every war shares. */
  record Tools(ModuleContext context, WarConfig config, WarKits kits) {}

  /** A mapped town. */
  record Site(World world, BattleBots.Survey survey) {}

  /**
   * The armies.
   *
   * @param size how many automatons a side has
   * @param gear what they wear
   */
  record Forces(int size, Gear gear) {}

  ModuleContext context() {
    return tools.context();
  }

  WarConfig config() {
    return tools.config();
  }

  WarKits kits() {
    return tools.kits();
  }

  World world() {
    return site.world();
  }

  WarConfig.Automatons automatons() {
    return config().rules().automatons();
  }
}
