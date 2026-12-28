package com.shepherdjerred.thestorm.voice.app;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.metrics.VoiceTelemetry;
import com.shepherdjerred.thestorm.core.players.IgnoreLookup;
import com.shepherdjerred.thestorm.core.players.MuteLookup;
import com.shepherdjerred.thestorm.voice.domain.VoiceAccessPolicy;
import com.shepherdjerred.thestorm.voice.domain.VoiceCopy;
import com.shepherdjerred.thestorm.voice.domain.VoiceGroupKind;
import com.shepherdjerred.thestorm.voice.domain.VoiceSessionTracker;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import java.util.function.BooleanSupplier;
import java.util.function.IntSupplier;
import java.util.function.Predicate;
import java.util.function.Supplier;

/**
 * Coordinates Simple Voice Chat access control, adoption/usage telemetry and ground-rules notices.
 * Every method is safe to call from Simple Voice Chat's asynchronous UDP threads.
 */
public final class VoiceCoordinator implements VoiceTelemetry {

  /** Player preferences, social context, and moderation lookups. */
  public record Access(
      VoicePreferenceService preferences,
      Supplier<VoiceSocialSnapshot> social,
      MuteLookup mutes,
      IgnoreLookup ignores) {}

  /** Live runtime gates, counts, and chat notification sink. */
  public record Gates(
      Predicate<UUID> isVanished,
      BooleanSupplier featureEnabled,
      IntSupplier activeGroupCount,
      BiConsumer<UUID, String> sendNotice) {}

  /** Analytics, metrics, and clock ports. */
  public record Telemetry(ProductAnalytics analytics, GameMetrics metrics, InstantSource time) {}

  /** External dependencies and ports needed by {@link VoiceCoordinator}. */
  public record Dependencies(Access access, Gates gates, Telemetry telemetry) {}

  private final Dependencies deps;
  private final VoiceSessionTracker tracker = new VoiceSessionTracker();
  private final Map<UUID, Instant> lastBlockNotice = new ConcurrentHashMap<>();
  private final GameMetrics.Counter connectionsTotal;
  private final GameMetrics.Counter groupsCreatedTotal;
  private final GameMetrics.Counter packetsBlockedTotal;

  public VoiceCoordinator(Dependencies deps) {
    this.deps = deps;
    var metrics = deps.telemetry().metrics();
    this.connectionsTotal =
        metrics.counter(
            "thestorm_voice_connections_total",
            "Completed Simple Voice Chat UDP handshakes.",
            List.of());
    this.groupsCreatedTotal =
        metrics.counter(
            "thestorm_voice_groups_created_total",
            "Simple Voice Chat groups created by group type.",
            List.of("type"));
    this.packetsBlockedTotal =
        metrics.counter(
            "thestorm_voice_packets_blocked_total",
            "Simple Voice Chat packets blocked by server policy.",
            List.of("reason"));
  }

  public void onConnected(UUID player) {
    var now = deps.telemetry().time().instant();
    if (!tracker.onConnected(player, now)) {
      return;
    }
    connectionsTotal.increment();
    var analytics = deps.telemetry().analytics();
    analytics.interaction(player, ProductAnalytics.Action.VOICE_CONNECTED);
    analytics.game(player, ProductAnalytics.GameEvent.STORM_VOICE_CONNECTED, Map.of());
    if (deps.access().preferences().markNoticeSeenIfFirst(player)) {
      deps.gates().sendNotice().accept(player, VoiceCopy.noticeWelcome());
    }
  }

  public void onDisconnected(UUID player) {
    lastBlockNotice.remove(player);
    tracker
        .onDisconnected(player, deps.telemetry().time().instant())
        .ifPresent(summary -> emitSessionEnded(player, summary));
  }

  public void onGroupCreated(UUID player, VoiceGroupKind kind, boolean hasPassword) {
    groupsCreatedTotal.increment(kind.wireLabel());
    tracker.onGroupUsed(player);
    var analytics = deps.telemetry().analytics();
    analytics.interaction(player, ProductAnalytics.Action.VOICE_GROUP_CREATED);
    analytics.game(
        player,
        ProductAnalytics.GameEvent.STORM_VOICE_GROUP_CREATED,
        Map.of("group_type", kind.wireLabel(), "has_password", hasPassword));
  }

  public void onGroupJoined(UUID player, VoiceGroupKind kind, boolean hasPassword) {
    tracker.onGroupUsed(player);
    var analytics = deps.telemetry().analytics();
    analytics.interaction(player, ProductAnalytics.Action.VOICE_GROUP_JOINED);
    analytics.game(
        player,
        ProductAnalytics.GameEvent.STORM_VOICE_GROUP_JOINED,
        Map.of("group_type", kind.wireLabel(), "has_password", hasPassword));
  }

  /**
   * Checks whether {@code speaker} may transmit a microphone packet now.
   *
   * @param hasAudio true when the Opus payload is non-empty (excludes end-of-speech sentinel
   *     frames)
   * @return true when Simple Voice Chat should forward the packet
   */
  public boolean allowMicrophone(UUID speaker, boolean hasAudio) {
    var now = deps.telemetry().time().instant();
    var lastNotice = lastBlockNotice.get(speaker);
    var decision =
        VoiceAccessPolicy.checkMicrophone(
            deps.gates().featureEnabled().getAsBoolean(),
            deps.access().mutes().isMuted(speaker),
            now,
            lastNotice);
    if (!decision.allowed()) {
      var reason = decision.reason();
      if (reason != null) {
        packetsBlockedTotal.increment(reason.metricLabel());
        if (decision.notifySpeaker()) {
          lastBlockNotice.put(speaker, now);
          var copy =
              reason == VoiceAccessPolicy.BlockReason.DISABLED
                  ? VoiceCopy.noticeDisabled()
                  : VoiceCopy.noticeMuted();
          deps.gates().sendNotice().accept(speaker, copy);
        }
      }
      return false;
    }
    if (hasAudio && tracker.onSpoke(speaker, now)) {
      deps.telemetry().analytics().interaction(speaker, ProductAnalytics.Action.VOICE_SPOKE);
    }
    return true;
  }

  /** Checks whether {@code receiver} may receive a voice packet from {@code sender}. */
  public boolean allowDelivery(UUID sender, UUID receiver) {
    if (sender.equals(receiver)) {
      return true;
    }
    var access = deps.access();
    var runtime = deps.gates();
    var social = access.social().get();
    var context =
        new VoiceAccessPolicy.DeliveryContext(
            runtime.featureEnabled().getAsBoolean(),
            access.preferences().preference(receiver).audience(),
            new VoiceAccessPolicy.Moderation(
                access.ignores().ignores(receiver, sender),
                runtime.isVanished().test(sender),
                social.canSeeVanished(receiver)),
            new VoiceAccessPolicy.Social(
                social.areFriends(receiver, sender),
                social.sameTown(receiver, sender),
                social.sameGame(receiver, sender)));
    var decision = VoiceAccessPolicy.checkDelivery(context);
    if (!decision.allowed()) {
      var reason = decision.reason();
      if (reason != null) {
        packetsBlockedTotal.increment(reason.metricLabel());
      }
      return false;
    }
    return true;
  }

  public void close() {
    var now = deps.telemetry().time().instant();
    tracker.closeAll(now).forEach(this::emitSessionEnded);
    lastBlockNotice.clear();
  }

  @Override
  public VoiceTelemetry.Snapshot snapshot() {
    return new VoiceTelemetry.Snapshot(
        tracker.connectedCount(), Math.max(0, deps.gates().activeGroupCount().getAsInt()));
  }

  private void emitSessionEnded(UUID player, VoiceSessionTracker.SessionSummary summary) {
    deps.telemetry()
        .analytics()
        .game(
            player,
            ProductAnalytics.GameEvent.STORM_VOICE_SESSION_ENDED,
            Map.of(
                "connected_seconds",
                summary.connectedSeconds(),
                "spoke",
                summary.spoke(),
                "speaking_seconds",
                summary.speakingSeconds(),
                "used_group",
                summary.usedGroup()));
  }
}
