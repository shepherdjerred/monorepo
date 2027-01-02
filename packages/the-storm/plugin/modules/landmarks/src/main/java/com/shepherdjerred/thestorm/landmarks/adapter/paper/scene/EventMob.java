package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;

/** What is special about one mob of an event. */
public interface EventMob {
  EventMob PLAIN = new EventMob() {};

  /** It is about to be hurt by a player. */
  default void hurt(EntityDamageEvent event, Player by) {}

  /** It is about to hurt a player, itself or with something it threw. */
  default void hits(Player player, EntityDamageByEntityEvent event) {}

  /** It is about to blow up. The vanilla explosion never happens. */
  default void blows() {}
}
