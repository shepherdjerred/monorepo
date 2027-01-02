package com.shepherdjerred.thestorm.skylands.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.skylands.app.NoKills;
import com.shepherdjerred.thestorm.skylands.app.PlaceTracker;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Area;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Corner;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Extent;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Place;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Weight;
import com.shepherdjerred.thestorm.skylands.app.SkylandsProgress;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.event.player.PlayerQuitEvent;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Titles on the way into a place and a quiet line on the way out. */
final class PlaceNamesTest {

  private static final SkylandsPlaces PLACES =
      new SkylandsPlaces(
          List.of(
              new Place(
                  "storm-spire-1",
                  "Thunderhead Spire",
                  "Storm Spire",
                  new Extent(
                      Weight.LANDMARK,
                      List.of(new Area(new Corner(100, 60, 0), new Corner(120, 90, 20)))))),
          List.of());

  private final List<String> titles = new ArrayList<>();
  private final SkylandsProgress progress = new SkylandsProgress(NoKills.loaded());
  private final List<String> reached = new ArrayList<>();
  private World skylands;
  private PlayerMock player;
  private PlaceNames names;
  private String choice = "chat";
  private boolean sounds = true;

  @BeforeEach
  void start() {
    var server = MockBukkit.mock();
    skylands = server.addSimpleWorld("skylands");
    player = server.addPlayer("Tester");
    var clock = InstantSource.fixed(Instant.EPOCH);
    names =
        new PlaceNames(
            new PlaceTracker(PLACES),
            progress,
            clock,
            new PlaceNames.Voice(
                new ActionBarChannel(clock, _ -> true),
                (_, title) -> titles.add(plain(title.title()) + " / " + plain(title.subtitle())),
                _ -> sounds,
                _ -> CompletableFuture.completedFuture(choice)));
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private void walkTo(int x) {
    player.teleport(new Location(skylands, x, 64, 10));
    names.look(skylands);
  }

  private static String plain(@Nullable Component text) {
    return text == null ? "" : PlainTextComponentSerializer.plainText().serialize(text);
  }

  @Test
  void onceOpenEachArrivalCountsOnceEvenForAPlayerWhoWasAlreadyThere() {
    progress.subscribe(
        new SkylandsProgress.Listener() {
          @Override
          public void opened() {
            reached.add("opened");
          }

          @Override
          public void defeated(UUID player) {}

          @Override
          public void reached(UUID player, String id) {
            reached.add(id);
          }
        });
    walkTo(110);
    assertThat(reached).isEmpty();

    progress.update(true);
    progress.update(true);
    walkTo(110);
    walkTo(111);
    assertThat(reached).containsExactly("opened", "storm-spire-1");

    walkTo(300);
    walkTo(110);
    assertThat(reached).containsExactly("opened", "storm-spire-1", "storm-spire-1");
  }

  @Test
  void aTitleAndASoftSoundNameAPlaceAndAQuietLineEndsIt() {
    walkTo(110);
    assertThat(titles).containsExactly("Thunderhead Spire / Storm Spire");
    assertThat(player.getHeardSounds()).hasSize(1);

    walkTo(300);
    assertThat(plain(player.nextActionBar())).isEqualTo("Leaving Thunderhead Spire");
    assertThat(titles).hasSize(1);
    assertThat(player.getHeardSounds()).hasSize(1);
  }

  @Test
  void aPlayerWhoTurnedAreaMessagesOffSeesAndHearsNothing() {
    choice = "off";
    walkTo(110);
    walkTo(300);
    assertThat(titles).isEmpty();
    assertThat(player.nextActionBar()).isNull();
    assertThat(player.getHeardSounds()).isEmpty();
  }

  @Test
  void aPlayerWhoChoseTheActionBarGetsNoTitle() {
    choice = "actionbar";
    walkTo(110);
    assertThat(titles).isEmpty();
    assertThat(plain(player.nextActionBar())).isEqualTo("Thunderhead Spire · Storm Spire");
  }

  @Test
  void soundsFollowTheHudSetting() {
    sounds = false;
    walkTo(110);
    assertThat(titles).hasSize(1);
    assertThat(player.getHeardSounds()).isEmpty();
  }

  @Test
  void aPlayerWhoLeftIsGreetedAgain() {
    walkTo(110);
    names.quit(
        new PlayerQuitEvent(player, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));
    names.look(skylands);
    assertThat(titles).hasSize(2);
  }
}
