package com.shepherdjerred.thestorm.skygear.domain;

import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;

/** Every custom item this module makes. The id is written on items, so it never changes. */
public enum GearKind {
  SKYGLASS,
  ROOT_CLAW,
  STORM_CORE,
  SKYSHIP_ROPE,
  BOTTLED_GUST,
  WIND_CHARM,
  SPENT_WIND_CHARM,
  GRAPPLING_HOOK_1,
  GRAPPLING_HOOK_2,
  GRAPPLING_HOOK_3,
  ROPE_BRIDGE_SHORT,
  ROPE_BRIDGE_MEDIUM,
  ROPE_BRIDGE_LONG,
  UPDRAFT_JAR,
  UPDRAFT_VENT;

  /** The id written on items and used in commands. */
  public String id() {
    return name().toLowerCase(Locale.ROOT);
  }

  public static Optional<GearKind> byId(String id) {
    return Arrays.stream(values()).filter(kind -> kind.id().equals(id)).findFirst();
  }

  public boolean isHook() {
    return this == GRAPPLING_HOOK_1 || this == GRAPPLING_HOOK_2 || this == GRAPPLING_HOOK_3;
  }

  public boolean isBridge() {
    return this == ROPE_BRIDGE_SHORT || this == ROPE_BRIDGE_MEDIUM || this == ROPE_BRIDGE_LONG;
  }

  /** Built into the world and taken back again. Such an item has a serial number. */
  public boolean isDeployed() {
    return isBridge() || this == UPDRAFT_VENT;
  }
}
