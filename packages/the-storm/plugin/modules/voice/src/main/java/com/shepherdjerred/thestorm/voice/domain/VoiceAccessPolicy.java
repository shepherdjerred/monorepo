package com.shepherdjerred.thestorm.voice.domain;

import java.time.Duration;
import java.time.Instant;
import org.jspecify.annotations.Nullable;

/** Pure rules deciding whether a microphone or sound packet is permitted. */
public final class VoiceAccessPolicy {

  /** Minimum interval between chat notices when a blocked player keeps transmitting. */
  public static final Duration NOTICE_COOLDOWN = Duration.ofSeconds(10);

  private VoiceAccessPolicy() {}

  /** Bounded Prometheus reason label for a blocked voice packet. */
  public enum BlockReason {
    MUTED("muted"),
    IGNORED("ignored"),
    VANISHED("vanished"),
    AUDIENCE("audience"),
    DISABLED("disabled");

    private final String metricLabel;

    BlockReason(String metricLabel) {
      this.metricLabel = metricLabel;
    }

    public String metricLabel() {
      return metricLabel;
    }
  }

  /** Outcome of evaluating one outgoing microphone packet. */
  public record MicDecision(boolean allowed, @Nullable BlockReason reason, boolean notifySpeaker) {

    public static final MicDecision ALLOWED = new MicDecision(true, null, false);

    public static MicDecision blocked(BlockReason reason, boolean notifySpeaker) {
      return new MicDecision(false, reason, notifySpeaker);
    }
  }

  /** Outcome of evaluating one outgoing sound packet to one recipient. */
  public record DeliveryDecision(boolean allowed, @Nullable BlockReason reason) {

    public static final DeliveryDecision ALLOWED = new DeliveryDecision(true, null);

    public static DeliveryDecision blocked(BlockReason reason) {
      return new DeliveryDecision(false, reason);
    }
  }

  /** Moderation and visibility flags between a speaker and recipient. */
  public record Moderation(
      boolean recipientIgnoresSender, boolean senderVanished, boolean recipientSeesVanished) {}

  /** Shared social context between a speaker and recipient. */
  public record Social(boolean mutualFriends, boolean sameTown, boolean sameGame) {}

  /** Facts describing one recipient's relationship to a speaker. */
  public record DeliveryContext(
      boolean featureEnabled,
      VoiceAudience recipientAudience,
      Moderation moderation,
      Social social) {}

  public static MicDecision checkMicrophone(
      boolean featureEnabled, boolean muted, Instant now, @Nullable Instant lastNotice) {
    if (!featureEnabled) {
      return MicDecision.blocked(BlockReason.DISABLED, shouldNotify(now, lastNotice));
    }
    if (muted) {
      return MicDecision.blocked(BlockReason.MUTED, shouldNotify(now, lastNotice));
    }
    return MicDecision.ALLOWED;
  }

  public static DeliveryDecision checkDelivery(DeliveryContext context) {
    if (!context.featureEnabled()) {
      return DeliveryDecision.blocked(BlockReason.DISABLED);
    }
    if (context.recipientAudience() == VoiceAudience.OFF) {
      return DeliveryDecision.blocked(BlockReason.AUDIENCE);
    }
    var moderation = context.moderation();
    if (moderation.recipientIgnoresSender()) {
      return DeliveryDecision.blocked(BlockReason.IGNORED);
    }
    if (moderation.senderVanished() && !moderation.recipientSeesVanished()) {
      return DeliveryDecision.blocked(BlockReason.VANISHED);
    }
    var social = context.social();
    return switch (context.recipientAudience()) {
      case EVERYONE -> DeliveryDecision.ALLOWED;
      case TOWN_AND_FRIENDS ->
          social.mutualFriends() || social.sameTown() || social.sameGame()
              ? DeliveryDecision.ALLOWED
              : DeliveryDecision.blocked(BlockReason.AUDIENCE);
      case FRIENDS ->
          social.mutualFriends() || social.sameGame()
              ? DeliveryDecision.ALLOWED
              : DeliveryDecision.blocked(BlockReason.AUDIENCE);
      case OFF -> DeliveryDecision.blocked(BlockReason.AUDIENCE);
    };
  }

  private static boolean shouldNotify(Instant now, @Nullable Instant lastNotice) {
    if (lastNotice == null) {
      return true;
    }
    return !Duration.between(lastNotice, now).minus(NOTICE_COOLDOWN).isNegative();
  }
}
