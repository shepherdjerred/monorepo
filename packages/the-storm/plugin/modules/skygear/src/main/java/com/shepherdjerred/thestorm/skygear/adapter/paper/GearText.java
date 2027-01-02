package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.skygear.domain.GearConfig;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import java.util.List;
import java.util.Objects;

/** What each custom item is called and what it says it does, with the configured numbers. */
final class GearText {

  private final GearConfig config;

  GearText(GearConfig config) {
    this.config = config;
  }

  String name(GearKind kind) {
    return switch (kind) {
      case SKYGLASS -> SkygearCopy.itemSkyglass();
      case ROOT_CLAW -> SkygearCopy.itemRootClaw();
      case STORM_CORE -> SkygearCopy.itemStormCore();
      case SKYSHIP_ROPE -> SkygearCopy.itemSkyshipRope();
      case BOTTLED_GUST -> SkygearCopy.itemBottledGust();
      case WIND_CHARM -> SkygearCopy.itemWindCharm();
      case SPENT_WIND_CHARM -> SkygearCopy.itemSpentWindCharm();
      case GRAPPLING_HOOK_1 -> SkygearCopy.itemGrapplingHook();
      case GRAPPLING_HOOK_2 -> SkygearCopy.itemGrapplingHookSecond();
      case GRAPPLING_HOOK_3 -> SkygearCopy.itemGrapplingHookThird();
      case ROPE_BRIDGE_SHORT -> SkygearCopy.itemRopeBridgeShort();
      case ROPE_BRIDGE_MEDIUM -> SkygearCopy.itemRopeBridgeMedium();
      case ROPE_BRIDGE_LONG -> SkygearCopy.itemRopeBridgeLong();
      case UPDRAFT_JAR -> SkygearCopy.itemUpdraftJar();
      case UPDRAFT_VENT -> SkygearCopy.itemUpdraftVent();
    };
  }

  List<String> lore(GearKind kind) {
    return switch (kind) {
      case SKYGLASS -> SkygearCopy.loreSkyglass();
      case ROOT_CLAW -> SkygearCopy.loreRootClaw();
      case STORM_CORE -> SkygearCopy.loreStormCore();
      case SKYSHIP_ROPE -> SkygearCopy.loreSkyshipRope();
      case BOTTLED_GUST -> SkygearCopy.loreBottledGust();
      case WIND_CHARM -> SkygearCopy.loreWindCharm();
      case SPENT_WIND_CHARM ->
          SkygearCopy.loreSpentWindCharm(config.movement().charm().recharge().toMinutes());
      case GRAPPLING_HOOK_1, GRAPPLING_HOOK_2, GRAPPLING_HOOK_3 ->
          SkygearCopy.loreGrapplingHook(
              Objects.requireNonNull(config.movement().hooks().get(kind)).range());
      case ROPE_BRIDGE_SHORT, ROPE_BRIDGE_MEDIUM, ROPE_BRIDGE_LONG ->
          SkygearCopy.loreRopeBridge(Objects.requireNonNull(config.building().bridges().get(kind)));
      case UPDRAFT_JAR ->
          SkygearCopy.loreUpdraftJar(config.movement().updraft().jar().life().toSeconds());
      case UPDRAFT_VENT -> SkygearCopy.loreUpdraftVent(config.building().vents().perPlayer());
    };
  }
}
