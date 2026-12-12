package com.shepherdjerred.thestorm.core.hud;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import net.kyori.adventure.text.Component;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class ActionBarChannelTest {
  private static final class Viewer extends PlayerMock {
    private final List<Component> messages = new ArrayList<>();

    private Viewer(ServerMock server) {
      super(server, "viewer");
    }

    @Override
    public void sendActionBar(Component message) {
      messages.add(message);
    }
  }

  private Instant now = Instant.parse("2026-12-11T00:00:00Z");
  private final Viewer viewer = new Viewer(MockBukkit.mock());
  private final AtomicBoolean combat = new AtomicBoolean(true);
  private final ActionBarChannel channel = new ActionBarChannel(() -> now, ignored -> combat.get());

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void anAbilityWinsUntilExpiryAndOnlyAnUnexpiredCueResumes() {
    var xp = Component.text("XP");
    var ability = Component.text("Ability");
    var latestXp = Component.text("More XP");
    channel.show(viewer, Source.SKILL_XP, xp, Duration.ofSeconds(1));
    channel.show(viewer, Source.ABILITY, ability, Duration.ofSeconds(2));
    channel.show(viewer, Source.SKILL_XP, latestXp, Duration.ofSeconds(3));
    assertThat(viewer.messages).containsExactly(xp, ability);

    now = now.plusSeconds(2);
    channel.tick();
    assertThat(viewer.messages).containsExactly(xp, ability, latestXp);

    now = now.plusSeconds(1);
    channel.tick();
    assertThat(viewer.messages).containsExactly(xp, ability, latestXp, Component.empty());
  }

  @Test
  void equallyPrioritizedCuesUseArrivalOrderAndClearingOneKeepsTheOther() {
    var area = Component.text("Town");
    var xp = Component.text("XP");
    channel.show(viewer, Source.AREA, area);
    channel.show(viewer, Source.SKILL_XP, xp);
    channel.clear(viewer.getUniqueId(), Source.SKILL_XP);
    channel.clear(viewer.getUniqueId(), Source.BOT);
    assertThat(viewer.messages).containsExactly(area, xp, area);
  }

  @Test
  void hidingCombatResumesOtherCuesImmediately() {
    var area = Component.text("Town");
    var countdown = Component.text("Combat");
    channel.show(viewer, Source.AREA, area);
    channel.show(viewer, Source.COMBAT, countdown);
    combat.set(false);
    channel.refresh(viewer.getUniqueId());
    combat.set(true);
    channel.refresh(viewer.getUniqueId());
    assertThat(viewer.messages).containsExactly(area, countdown, area, countdown);
  }

  @Test
  void quittingForgetsTheOldCuesWithoutSendingAnotherMessage() {
    var original = Component.text("Town");
    channel.show(viewer, Source.AREA, original);
    channel.forget(viewer.getUniqueId());
    now = now.plusSeconds(10);
    channel.tick();
    assertThat(viewer.messages).containsExactly(original);
  }
}
