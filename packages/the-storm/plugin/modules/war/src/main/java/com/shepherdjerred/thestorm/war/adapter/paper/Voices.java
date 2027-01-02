package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.war.domain.Bearing;
import com.shepherdjerred.thestorm.war.domain.Callouts;
import com.shepherdjerred.thestorm.war.domain.Commander;
import com.shepherdjerred.thestorm.war.domain.Scene;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.WarCopy;
import java.util.EnumMap;
import java.util.Map;
import java.util.Optional;

/** Passes on to players what the automatons near them call out. */
final class Voices {

  private final Soldiers soldiers;
  private final Recruits recruits;
  private final Map<Side, Callouts> callouts = new EnumMap<>(Side.class);

  Voices(Soldiers soldiers, Recruits recruits) {
    this.soldiers = soldiers;
    this.recruits = recruits;
    for (var side : Side.values()) callouts.put(side, new Callouts());
  }

  /** Has {@code side} call out what is new in {@code plan}, {@code seconds} after its last. */
  void pass(Side side, Commander.Plan plan, Scene scene, double seconds) {
    var calls = Optional.ofNullable(callouts.get(side)).orElseThrow().listen(plan, scene, seconds);
    for (var call : calls) recruits.tell(call.to(), text(call, soldiers.name(call.by())));
  }

  private static String text(Callouts.Call call, String name) {
    var where = where(call.where());
    return switch (call.kind()) {
      case BACK -> WarCopy.callBack(name);
      case HELP -> WarCopy.callHelp(name, where);
      case PUSH -> WarCopy.callPush(name, where);
      case WITH -> WarCopy.callWith(name);
    };
  }

  private static String where(Bearing bearing) {
    return switch (bearing) {
      case HERE -> WarCopy.callWhereHere();
      case NORTH -> WarCopy.callWhereNorth();
      case NORTHEAST -> WarCopy.callWhereNortheast();
      case EAST -> WarCopy.callWhereEast();
      case SOUTHEAST -> WarCopy.callWhereSoutheast();
      case SOUTH -> WarCopy.callWhereSouth();
      case SOUTHWEST -> WarCopy.callWhereSouthwest();
      case WEST -> WarCopy.callWhereWest();
      case NORTHWEST -> WarCopy.callWhereNorthwest();
    };
  }
}
