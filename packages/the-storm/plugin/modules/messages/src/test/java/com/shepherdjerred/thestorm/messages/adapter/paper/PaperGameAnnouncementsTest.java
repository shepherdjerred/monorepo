package com.shepherdjerred.thestorm.messages.adapter.paper;

import static java.util.Objects.requireNonNull;
import static java.util.UUID.randomUUID;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncementRollout;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements.Eligibility;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements.Kind;
import com.shepherdjerred.thestorm.messages.domain.Channel;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class PaperGameAnnouncementsTest {

  private static final Component LOBBY =
      Component.text("Search and Destroy lobby opened by Alice · ")
          .append(GameAnnouncements.button("Join", "/rwf join"));

  private ServerMock server;
  private PreferenceStore preferences;
  private final MainThread main = new MainThread();
  private Instant now = Instant.parse("2026-12-09T12:00:00Z");
  private GameAnnouncementRollout rollout = GameAnnouncementRollout.fixed(true);

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    preferences = new PreferenceStore(MockBukkit.createMockPlugin());
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  private GameAnnouncements announcements() {
    InstantSource clock = () -> now;
    return new PaperGameAnnouncements(
        new PaperGameAnnouncements.Audience(server, preferences, main, clock),
        () -> rollout.enabled(),
        ComponentLogger.logger(PaperGameAnnouncementsTest.class));
  }

  @Test
  void everyListenerGetsAClickableLabelledMessageOnTheMainThread() {
    var alice = server.addPlayer("Alice");
    var bob = server.addPlayer("Bob");

    announcements().announce("rwf", Kind.LOBBY_OPENED, LOBBY, Eligibility.everyone());

    assertThat(alice.nextComponentMessage()).isNull();
    main.drain();
    for (var player : List.of(alice, bob)) {
      var message = requireNonNull(player.nextComponentMessage(), "no announcement");
      assertThat(plain(message))
          .isEqualTo("[Games]: Search and Destroy lobby opened by Alice · [Join]");
      assertThat(clicks(message)).containsExactly("/rwf join");
    }
  }

  @Test
  void playersWhoMutedGamesHearNothing() {
    var alice = server.addPlayer("Alice");
    var bob = server.addPlayer("Bob");
    preferences.toggle(bob, Channel.GAMES);

    announcements().announce("rwf", Kind.LOBBY_OPENED, LOBBY, Eligibility.everyone());
    main.drain();

    assertThat(alice.nextComponentMessage()).isNotNull();
    assertThat(bob.nextComponentMessage()).isNull();
  }

  @Test
  void aMuteBeforeDeliveryStillCounts() {
    var alice = server.addPlayer("Alice");

    announcements().announce("rwf", Kind.LOBBY_OPENED, LOBBY, Eligibility.everyone());
    preferences.toggle(alice, Channel.GAMES);
    main.drain();

    assertThat(alice.nextComponentMessage()).isNull();
  }

  @Test
  void onlyEligiblePlayersHearItAndAFailedCheckCountsAsNo() {
    var alice = server.addPlayer("Alice");
    var bob = server.addPlayer("Bob");
    var carol = server.addPlayer("Carol");
    var pending = new CompletableFuture<Boolean>();
    Eligibility gate =
        player -> {
          if (player.equals(alice.getUniqueId())) {
            return pending;
          }
          if (player.equals(bob.getUniqueId())) {
            return CompletableFuture.completedFuture(false);
          }
          return CompletableFuture.failedFuture(new IllegalStateException("flags down"));
        };

    announcements().announce("rwf", Kind.STARTED, LOBBY, gate);
    main.drain();
    assertThat(alice.nextComponentMessage()).isNull();

    pending.complete(true);
    main.drain();

    assertThat(alice.nextComponentMessage()).isNotNull();
    assertThat(bob.nextComponentMessage()).isNull();
    assertThat(carol.nextComponentMessage()).isNull();
  }

  @Test
  void theRolloutOffOrFailingSendsNothing() {
    var alice = server.addPlayer("Alice");
    rollout = GameAnnouncementRollout.fixed(false);
    var games = announcements();

    games.announce("rwf", Kind.LOBBY_OPENED, LOBBY, Eligibility.everyone());
    main.drain();
    assertThat(alice.nextComponentMessage()).isNull();

    rollout = () -> CompletableFuture.failedFuture(new IllegalStateException("flags down"));
    games.announce("arena:colosseum", Kind.LOBBY_OPENED, LOBBY, Eligibility.everyone());
    main.drain();
    assertThat(alice.nextComponentMessage()).isNull();
  }

  @Test
  void eachGameAndKindGoesOutAtMostOnceAMinute() {
    var alice = server.addPlayer("Alice");
    var games = announcements();

    games.announce("rwf", Kind.LOBBY_OPENED, LOBBY, Eligibility.everyone());
    now = now.plus(Duration.ofSeconds(59));
    games.announce("rwf", Kind.LOBBY_OPENED, LOBBY, Eligibility.everyone());
    games.announce("rwf", Kind.FINISHED, Component.text("Red Team won"), Eligibility.everyone());
    now = now.plus(Duration.ofSeconds(1));
    games.announce("rwf", Kind.LOBBY_OPENED, LOBBY, Eligibility.everyone());
    main.drain();

    assertThat(messages(alice))
        .containsExactly(
            "[Games]: Search and Destroy lobby opened by Alice · [Join]",
            "[Games]: Red Team won",
            "[Games]: Search and Destroy lobby opened by Alice · [Join]");
  }

  @Test
  void citizensNpcsAreNeverAnnouncedTo() {
    var npc =
        new PlayerMock(server, "Bot", randomUUID()) {
          @Override
          public boolean hasMetadata(String metadataKey) {
            return "NPC".equals(metadataKey);
          }
        };
    server.addPlayer(npc);
    var checked = new ArrayList<UUID>();

    announcements()
        .announce(
            "rwf",
            Kind.LOBBY_OPENED,
            LOBBY,
            player -> {
              checked.add(player);
              return CompletableFuture.completedFuture(true);
            });
    main.drain();

    assertThat(checked).isEmpty();
    assertThat(npc.nextComponentMessage()).isNull();
  }

  private static List<String> messages(PlayerMock player) {
    var out = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      out.add(plain(message));
    }
    return out;
  }

  private static String plain(Component message) {
    return PlainTextComponentSerializer.plainText().serialize(message);
  }

  /** Every command a click anywhere in {@code message} runs. */
  private static List<String> clicks(Component message) {
    var out = new ArrayList<String>();
    collect(message, out);
    return out;
  }

  private static void collect(Component component, List<String> out) {
    var click = component.clickEvent();
    if (click != null
        && ClickEvent.Action.RUN_COMMAND.equals(click.action())
        && click.payload() instanceof ClickEvent.Payload.Text text) {
      out.add(text.value());
    }
    component.children().forEach(child -> collect(child, out));
  }

  /** A main thread the test drains by hand, so delivery order is observable. */
  private static final class MainThread implements Scheduler {
    private final List<Runnable> tasks = new ArrayList<>();

    @Override
    public void runOnMainThread(Runnable task) {
      tasks.add(task);
    }

    @Override
    public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
      throw new UnsupportedOperationException("announcements never delay");
    }

    @Override
    public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
      throw new UnsupportedOperationException("announcements never repeat");
    }

    @Override
    public Executor mainThread() {
      return this::runOnMainThread;
    }

    void drain() {
      while (!tasks.isEmpty()) {
        tasks.removeFirst().run();
      }
    }
  }
}
