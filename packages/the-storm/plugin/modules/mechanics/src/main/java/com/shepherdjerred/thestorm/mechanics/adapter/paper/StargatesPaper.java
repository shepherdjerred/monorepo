package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.core.livemap.LiveMapPoints;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.mechanics.adapter.db.JooqStargateStore;
import com.shepherdjerred.thestorm.mechanics.adapter.remote.FlagsStargatesGate;
import com.shepherdjerred.thestorm.mechanics.app.StargateAccess;
import com.shepherdjerred.thestorm.mechanics.app.StargateBook;
import com.shepherdjerred.thestorm.mechanics.app.StargateRegistry;
import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateConfig;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jspecify.annotations.Nullable;

/** Installs the gate listeners and fails closed until storage and rollout are ready. */
public final class StargatesPaper {
  private final StargatePortals portals;
  private final StargateServerHub serverHub;
  private final @Nullable FlagsStargatesGate rollout;
  private final AtomicBoolean enabled;
  private final Cancellable liveMap;

  private StargatesPaper(
      StargatePortals portals,
      StargateServerHub serverHub,
      @Nullable FlagsStargatesGate rollout,
      AtomicBoolean enabled,
      Cancellable liveMap) {
    this.portals = portals;
    this.serverHub = serverHub;
    this.rollout = rollout;
    this.enabled = enabled;
    this.liveMap = liveMap;
  }

  private static void registerCapture(ModuleContext context, StargateBook book) {
    var capture =
        context
            .services()
            .require(com.shepherdjerred.thestorm.core.capture.CaptureInspection.class);
    capture.registerCleanup("stargate-network", book::removeCaptureNetwork);
    capture.registerPlayer(
        "stargate.networks",
        player -> {
          if (!book.ready()) throw new IllegalStateException("Stargates are loading or saving");
          return book.registry().networks().stream()
              .filter(network ->
                  network.access()
                          instanceof
                          com.shepherdjerred.thestorm.mechanics.domain.stargate.NetworkAccess
                              .Private(var owner, _)
                      && owner.equals(player))
              .map(network -> network.id() + ":" + network.name())
              .sorted()
              .collect(java.util.stream.Collectors.joining(","));
        });
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.capture.CaptureInspection.class)
        .register(
            "stargates",
            area -> {
              if (!book.ready()) throw new IllegalStateException("Stargates are loading or saving");
              return book.registry().gates().stream()
                  .filter(gate ->
                      area.contains(
                          gate.worldId(), gate.sign().x(), gate.sign().y(), gate.sign().z()))
                  .map(gate -> gate.id().toString())
                  .sorted()
                  .collect(java.util.stream.Collectors.joining(","));
            });
  }

  public static StargatesPaper start(
      ModuleContext context, StargateConfig config, @Nullable FlagsStargatesGate rollout) {
    var enabled = new AtomicBoolean(false);
    var storage =
        new WorldStargateStore(context, new JooqStargateStore(context.database(), context.time()));
    var book = new StargateBook(storage, context.scheduler().mainThread());
    storage.attach(book);
    var access =
        new StargateAccess(
            context.services().require(TrackLevels.class),
            context.services().require(TownMembership.class),
            config.limits());
    registerCapture(context, book);
    var settings = new StargateSettings(config.openFor(), enabled::get);
    var portals = new StargatePortals(context, book, access, settings);
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .registerEarly("stargates", portals::resetPlayer);
    var serverHub = new StargateServerHub(context, book, settings, config.serverGates());
    var events = context.plugin().getServer().getPluginManager();
    events.addPermission(
        new org.bukkit.permissions.Permission(
            StargateAccess.USE_RESTRICTED,
            "Dial and travel on restricted Stargate networks.",
            org.bukkit.permissions.PermissionDefault.OP));
    events.registerEvents(storage, context.plugin());
    events.registerEvents(new StargateProtection(context, book, portals), context.plugin());
    events.registerEvents(
        new StargateCreation(context, book, access, enabled::get), context.plugin());
    events.registerEvents(portals, context.plugin());
    events.registerEvents(serverHub, context.plugin());
    var commands = new StargateCommands(context, book, access, portals);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
    var _ =
        book.load()
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (!context.plugin().isEnabled()) return;
                  if (failure != null)
                    context
                        .logger()
                        .error("Stargates remain guarded: storage could not load", failure);
                  else {
                    portals.reconcileLoaded();
                    serverHub.reconcileLoaded();
                  }
                },
                context.scheduler().mainThread());

    if (rollout == null) {
      context.logger().info("Stargates are disabled: no flags evaluation configuration");
    } else {
      var _ =
          rollout
              .enabled()
              .whenCompleteAsync(
                  (value, failure) -> {
                    if (!context.plugin().isEnabled()) return;
                    if (failure != null)
                      context
                          .logger()
                          .error("Stargates remain disabled: rollout evaluation failed", failure);
                    else enabled.set(Boolean.TRUE.equals(value));
                  },
                  context.scheduler().mainThread());
    }
    var liveMap =
        LiveMapPoints.start(
            context,
            LiveMapPoints.Layer.current("thestorm-stargates", MechanicsCopy.stargateMapLabel()),
            LiveMapPoints.Layer.old("stargates", MechanicsCopy.stargateMapLabelOld()),
            () -> publicPoints(context, book, enabled.get()));
    return new StargatesPaper(
        portals,
        serverHub,
        rollout,
        enabled,
        () -> {
          liveMap.cancel();
          events.removePermission(StargateAccess.USE_RESTRICTED);
        });
  }

  private static LiveMapPoints.Places publicPoints(
      ModuleContext context, StargateBook book, boolean enabled) {
    if (!enabled || !book.ready()) return new LiveMapPoints.Places(List.of(), List.of());
    var server = context.plugin().getServer();
    return LiveMapPoints.Places.split(
        book.registry().publicGates(),
        StargateRegistry::fromOlderMap,
        gate ->
            Optional.ofNullable(server.getWorld(gate.worldId()))
                .map(world -> {
                  var sign = gate.sign();
                  return new LiveMapPoints.Point(
                      gate.id().toString(),
                      world.getName(),
                      sign.x() + 0.5,
                      sign.y() + 0.5,
                      sign.z() + 0.5,
                      gate.name());
                }));
  }

  public void stop() {
    enabled.set(false);
    liveMap.cancel();
    portals.stop();
    serverHub.stop();
    if (rollout != null) rollout.close();
  }
}
