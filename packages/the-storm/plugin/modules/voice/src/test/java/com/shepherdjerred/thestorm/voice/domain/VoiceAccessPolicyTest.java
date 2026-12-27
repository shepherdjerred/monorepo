package com.shepherdjerred.thestorm.voice.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import org.junit.jupiter.api.Test;

final class VoiceAccessPolicyTest {

  private static final Instant T0 = Instant.parse("2026-12-26T20:00:00Z");

  @Test
  void microphoneAllowsWhenEnabledAndNotMuted() {
    var decision = VoiceAccessPolicy.checkMicrophone(true, false, T0, null);
    assertThat(decision).isEqualTo(VoiceAccessPolicy.MicDecision.ALLOWED);
  }

  @Test
  void microphoneBlocksMutedAndThrottlesNotices() {
    var first = VoiceAccessPolicy.checkMicrophone(true, true, T0, null);
    assertThat(first.allowed()).isFalse();
    assertThat(first.reason()).isEqualTo(VoiceAccessPolicy.BlockReason.MUTED);
    assertThat(first.notifySpeaker()).isTrue();

    var withinCooldown = VoiceAccessPolicy.checkMicrophone(true, true, T0.plusSeconds(5), T0);
    assertThat(withinCooldown.allowed()).isFalse();
    assertThat(withinCooldown.notifySpeaker()).isFalse();

    var afterCooldown = VoiceAccessPolicy.checkMicrophone(true, true, T0.plusSeconds(10), T0);
    assertThat(afterCooldown.allowed()).isFalse();
    assertThat(afterCooldown.notifySpeaker()).isTrue();
  }

  @Test
  void microphoneBlocksWhenFeatureDisabled() {
    var decision = VoiceAccessPolicy.checkMicrophone(false, false, T0, null);
    assertThat(decision.allowed()).isFalse();
    assertThat(decision.reason()).isEqualTo(VoiceAccessPolicy.BlockReason.DISABLED);
    assertThat(decision.notifySpeaker()).isTrue();
  }

  @Test
  void deliveryRespectsFeatureFlagOffIgnoreAndVanishFirst() {
    var allSocial = new VoiceAccessPolicy.Social(true, true, true);
    var noSocial = new VoiceAccessPolicy.Social(false, false, false);
    var clean = new VoiceAccessPolicy.Moderation(false, false, false);

    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(
                    false, VoiceAudience.EVERYONE, clean, allSocial)))
        .isEqualTo(
            VoiceAccessPolicy.DeliveryDecision.blocked(VoiceAccessPolicy.BlockReason.DISABLED));

    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(true, VoiceAudience.OFF, clean, allSocial)))
        .isEqualTo(
            VoiceAccessPolicy.DeliveryDecision.blocked(VoiceAccessPolicy.BlockReason.AUDIENCE));

    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(
                    true,
                    VoiceAudience.EVERYONE,
                    new VoiceAccessPolicy.Moderation(true, false, false),
                    allSocial)))
        .isEqualTo(
            VoiceAccessPolicy.DeliveryDecision.blocked(VoiceAccessPolicy.BlockReason.IGNORED));

    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(
                    true,
                    VoiceAudience.EVERYONE,
                    new VoiceAccessPolicy.Moderation(false, true, false),
                    allSocial)))
        .isEqualTo(
            VoiceAccessPolicy.DeliveryDecision.blocked(VoiceAccessPolicy.BlockReason.VANISHED));

    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(
                    true,
                    VoiceAudience.EVERYONE,
                    new VoiceAccessPolicy.Moderation(false, true, true),
                    noSocial)))
        .isEqualTo(VoiceAccessPolicy.DeliveryDecision.ALLOWED);
  }

  @Test
  void deliveryEnforcesTownAndFriendsAndGameAudiences() {
    var clean = new VoiceAccessPolicy.Moderation(false, false, false);

    // TOWN_AND_FRIENDS allows mutual friends, same town, or same game; blocks strangers.
    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(
                    true,
                    VoiceAudience.TOWN_AND_FRIENDS,
                    clean,
                    new VoiceAccessPolicy.Social(false, false, false))))
        .isEqualTo(
            VoiceAccessPolicy.DeliveryDecision.blocked(VoiceAccessPolicy.BlockReason.AUDIENCE));
    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(
                    true,
                    VoiceAudience.TOWN_AND_FRIENDS,
                    clean,
                    new VoiceAccessPolicy.Social(false, true, false))))
        .isEqualTo(VoiceAccessPolicy.DeliveryDecision.ALLOWED);
    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(
                    true,
                    VoiceAudience.TOWN_AND_FRIENDS,
                    clean,
                    new VoiceAccessPolicy.Social(false, false, true))))
        .isEqualTo(VoiceAccessPolicy.DeliveryDecision.ALLOWED);

    // FRIENDS allows mutual friends or same game, but not town-only strangers.
    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(
                    true,
                    VoiceAudience.FRIENDS,
                    clean,
                    new VoiceAccessPolicy.Social(false, true, false))))
        .isEqualTo(
            VoiceAccessPolicy.DeliveryDecision.blocked(VoiceAccessPolicy.BlockReason.AUDIENCE));
    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(
                    true,
                    VoiceAudience.FRIENDS,
                    clean,
                    new VoiceAccessPolicy.Social(true, false, false))))
        .isEqualTo(VoiceAccessPolicy.DeliveryDecision.ALLOWED);
    assertThat(
            VoiceAccessPolicy.checkDelivery(
                new VoiceAccessPolicy.DeliveryContext(
                    true,
                    VoiceAudience.FRIENDS,
                    clean,
                    new VoiceAccessPolicy.Social(false, false, true))))
        .isEqualTo(VoiceAccessPolicy.DeliveryDecision.ALLOWED);
  }
}
