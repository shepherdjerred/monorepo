package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.landmarks.adapter.config.LandmarkFiles;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Tools;
import com.shepherdjerred.thestorm.landmarks.app.LandmarkStore;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.skygear.app.SkyMaterials;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import java.util.List;
import org.bukkit.World;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;

/** The running landmarks. */
public final class LandmarksPaper {
  private final LandmarkEvents events;
  private final List<Listener> listeners;

  private LandmarksPaper(LandmarkEvents events, List<Listener> listeners) {
    this.events = events;
    this.listeners = listeners;
  }

  /** Starts everything in {@code world}. Events begin once the store has answered. */
  public static LandmarksPaper start(
      ModuleContext context, World world, LandmarkFiles files, LandmarkStore store) {
    var services = context.services();
    var tools = Tools.of(context, world, files.config());
    var items =
        new LootItems(
            files.loot(),
            new LootItems.Makers(
                services.require(StormShards.class),
                services.require(SpellScrolls.class),
                services.require(SkyMaterials.class)),
            context.random());
    var spots = services.require(SkylandsSpots.class);
    var built = new LandmarkEvents.Built(services.require(SkylandsPlaces.class), spots);
    var events = new LandmarkEvents(tools, store, built, files.landmarks());
    var chests = new Chests(context.random());
    var compasses = new Compasses(world, events.goals());
    var stock = new Containers.Stock(files.loot(), items, store, compasses);
    var containers = new Containers(tools, stock, events, chests);
    containers.know(spots);
    var listeners =
        List.of(
            events,
            containers,
            chests,
            new EventMobListener(tools.mobs()),
            new BookListener(
                world,
                files.config().bookDrops(),
                items,
                new BookListener.Source(services.require(MobLevels.class), context.random())));
    var plugin = context.plugin();
    listeners.forEach(
        listener -> plugin.getServer().getPluginManager().registerEvents(listener, plugin));
    var _ =
        store
            .rests()
            .whenCompleteAsync(
                (rests, failure) -> {
                  if (failure == null) events.start(rests);
                  else
                    context.logger().error("Landmark events are off: could not load them", failure);
                },
                context.scheduler().mainThread());
    return new LandmarksPaper(events, listeners);
  }

  public void stop() {
    events.stop();
    listeners.forEach(HandlerList::unregisterAll);
  }
}
