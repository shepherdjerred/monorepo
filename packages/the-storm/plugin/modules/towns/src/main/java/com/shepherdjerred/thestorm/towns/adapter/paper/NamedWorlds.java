package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.towns.domain.TownsConfig;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelsConfig;
import java.util.TreeSet;

/** The worlds the towns configuration names. */
public final class NamedWorlds {

  private NamedWorlds() {}

  /**
   * Every world {@code towns.yml} names must be loaded: a misspelt world would leave its claims or
   * regions silently unprotected. Only a generated world that stays closed may be missing, because
   * nobody can enter it.
   */
  public static void require(ModuleContext context, TownsConfig config, ParcelsConfig parcels) {
    var server = context.plugin().getServer();
    var generated = GeneratedWorlds.from(context.services());
    var named = new TreeSet<String>(config.claims().worlds());
    config
        .regions()
        .forEach(region -> region.areas().all().forEach(area -> named.add(area.world())));
    parcels.parcels().forEach(parcel -> named.add(parcel.area().world()));
    var missing =
        named.stream()
            .filter(world -> server.getWorld(world) == null && !generated.isMissing(world))
            .toList();
    if (!missing.isEmpty()) {
      throw new IllegalStateException(
          "towns.yml or parcels.yml names worlds the server has not loaded: "
              + String.join(", ", missing));
    }
  }
}
