package com.shepherdjerred.thestorm.voice;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.metrics.VoiceTelemetry;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.IgnoreLookup;
import com.shepherdjerred.thestorm.core.players.MuteLookup;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.snd.app.MatchView;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import com.shepherdjerred.thestorm.voice.adapter.db.JooqVoiceStore;
import com.shepherdjerred.thestorm.voice.adapter.paper.VoiceContextSampler;
import com.shepherdjerred.thestorm.voice.adapter.paper.VoicePresenceListener;
import com.shepherdjerred.thestorm.voice.adapter.paper.VoiceSettings;
import com.shepherdjerred.thestorm.voice.adapter.voicechat.StormVoicechatPlugin;
import com.shepherdjerred.thestorm.voice.app.VoiceBridge;
import com.shepherdjerred.thestorm.voice.app.VoiceCoordinator;
import com.shepherdjerred.thestorm.voice.app.VoicePreferenceService;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.bukkit.event.HandlerList;
import org.jspecify.annotations.Nullable;

/**
 * Optional Simple Voice Chat integration: syncs chat mutes, {@code /ignore}, vanish visibility and
 * {@code /settings} voice audience (hooked into Friends, Towns, Mob Arena and Search and Destroy),
 * enforces {@link ManagedGameplay#VOICE_CHAT}, delivers a one-time ground-rules notice and reports
 * adoption and usage telemetry to Product Analytics and Prometheus.
 */
public final class VoiceModule implements StormModule {

  private static final Duration SNAPSHOT_PERIOD = Duration.ofSeconds(1);

  private @Nullable Running running;

  private record Running(
      VoiceCoordinator coordinator,
      VoicePresenceListener listener,
      Cancellable sampleTask,
      AtomicReference<@Nullable VoiceBridge> bridge) {}

  @Override
  public String id() {
    return "voice";
  }

  @Override
  public void enable(ModuleContext context) {
    context.database().migrate(id(), VoiceModule.class.getClassLoader());
    var logger = context.logger();
    var server = context.plugin().getServer();

    var store = new JooqVoiceStore(context.database());
    var preferences =
        new VoicePreferenceService(
            store, failure -> logger.error("Saving voice preference failed", failure));
    VoiceSettings.bind(preferences, context.services().require(SettingsRegistry.class));
    context.services().require(PlayerResetRegistry.class).register(id(), preferences::resetPlayer);

    var sampler =
        new VoiceContextSampler(
            server,
            new VoiceContextSampler.Sources(
                new VoiceContextSampler.Upstream(
                    context.services().find(Friends.class),
                    context.services().find(TownMembership.class),
                    context.services().find(ArenaPresence.class),
                    context.services().find(MatchView.class)),
                context.services().require(ManagedGameplay.class),
                logger));
    sampler.sample();

    var bridgeRef = new AtomicReference<@Nullable VoiceBridge>();
    var mainThread = context.scheduler().mainThread();
    var coordinator =
        new VoiceCoordinator(
            new VoiceCoordinator.Dependencies(
                new VoiceCoordinator.Access(
                    preferences,
                    sampler::snapshot,
                    MuteLookup.from(context.services()),
                    IgnoreLookup.from(context.services())),
                new VoiceCoordinator.Gates(
                    PlayerVisibility::hidden,
                    sampler::featureEnabled,
                    () -> {
                      var handle = bridgeRef.get();
                      return handle == null ? 0 : handle.activeGroupCount();
                    },
                    (UUID playerId, String template) ->
                        mainThread.execute(() -> {
                          var player = server.getPlayer(playerId);
                          if (player != null) {
                            player.sendMessage(MiniCopy.render(template));
                          }
                        })),
                new VoiceCoordinator.Telemetry(
                    context.analytics(),
                    context.services().require(GameMetrics.class),
                    context.time())));
    context.services().provide(VoiceTelemetry.class, coordinator);

    if (server.getPluginManager().isPluginEnabled("voicechat")) {
      StormVoicechatPlugin.register(server, coordinator, logger).ifPresent(bridgeRef::set);
    } else {
      logger.info("Simple Voice Chat plugin is not installed; voice integration stays idle");
    }

    var listener = new VoicePresenceListener(coordinator, sampler);
    server.getPluginManager().registerEvents(listener, context.plugin());
    var sampleTask =
        context.scheduler().repeatOnMainThread(SNAPSHOT_PERIOD, SNAPSHOT_PERIOD, sampler::sample);
    running = new Running(coordinator, listener, sampleTask, bridgeRef);

    var _ =
        preferences
            .load()
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) {
                    logger.error("Loading voice preferences failed; stopping the server", failure);
                    server.shutdown();
                  }
                },
                mainThread);
  }

  @Override
  public void disable() {
    var current = running;
    running = null;
    if (current == null) {
      return;
    }
    current.sampleTask().cancel();
    HandlerList.unregisterAll(current.listener());
    var handle = current.bridge().getAndSet(null);
    if (handle != null) {
      handle.close();
    }
    current.coordinator().close();
  }
}
