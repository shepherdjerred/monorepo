package com.shepherdjerred.thestorm.snd;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.snd.adapter.db.JooqSnapshotStore;
import com.shepherdjerred.thestorm.snd.app.SndFeatures;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Starting a new match once only bots are left fighting, on MockBukkit: the fallen hold the "Start
 * new match" item exactly while no human fights, {@code /snd restart} and the item stop the match
 * and bring the fallen and the watchers into the next lobby, and the flag off changes nothing. A
 * player who left a live match comes back to their team as a spectator and keeps it alive.
 */
final class SndRestartTest {

  /** The hotbar slot the item is given in. */
  private static final int RESTART_SLOT = 7;

  /** Spectator tools and starting a new match on, everything else as before. */
  private static final SndFeatures RESTART =
      new SndFeatures(false, false, false, false, true, false, false, false, false, true, false);

  /** Spectator tools on, starting a new match off. */
  private static final SndFeatures TOOLS_ONLY =
      new SndFeatures(false, false, false, false, true, false, false, false, false, false, false);

  @TempDir Path directory;
  private @Nullable SndHarness running;

  @AfterEach
  void stop() {
    if (running != null) {
      running.close();
    }
  }

  private SndHarness start(SndFeatures features) {
    var harness = SndHarness.prepare(directory);
    running = harness;
    harness.features = features;
    return harness.enable(directory);
  }

  private SndHarness harness() {
    return requireNonNull(running);
  }

  /** {@code player} dies with no killer and respawns as a flying ghost. */
  private void fall(PlayerMock player) {
    player.setHealth(0);
    harness().until(() -> !harness().combatant(player).alive());
    player.respawn();
    harness().until(player::isFlying);
  }

  private static boolean holdsRestart(PlayerMock player) {
    var item = player.getInventory().getItem(RESTART_SLOT);
    if (item == null || item.getType() != Material.EMERALD || !item.hasItemMeta()) {
      return false;
    }
    var name = item.getItemMeta().displayName();
    return name != null
        && PlainTextComponentSerializer.plainText().serialize(name).equals("Start new match");
  }

  /** Runs {@code command} as {@code player} until a message containing {@code text} arrives. */
  private List<String> answer(PlayerMock player, String command, String text) {
    SndHarness.messages(player);
    player.performCommand(command);
    return awaitMessage(player, text);
  }

  private List<String> awaitMessage(PlayerMock player, String text) {
    var seen = new ArrayList<String>();
    harness()
        .until(() -> {
          seen.addAll(SndHarness.messages(player));
          return seen.stream().anyMatch(m -> m.contains(text));
        });
    return seen;
  }

  /** {@code /snd spectate}, until the watcher stands in spectator mode with a stored snapshot. */
  private void watch(PlayerMock player) {
    player.performCommand("snd spectate");
    harness().until(() -> player.getGameMode() == GameMode.SPECTATOR);
    harness()
        .until(() ->
            new JooqSnapshotStore(harness().database)
                .loadAll().join().stream().anyMatch(s -> s.player().equals(player.getUniqueId())));
  }

  /** Every bot on {@code team} dies, which ends the match. */
  private void felled(TeamColor team) {
    for (var bot : harness().bots.spawned()) {
      var view =
          harness().snapshot().combatant(harness().bots.idOf(bot).orElseThrow()).orElseThrow();
      if (view.alive() && view.team().filter(team::equals).isPresent()) {
        bot.setHealth(0);
      }
    }
  }

  @Test
  void theFallenHoldTheItemOnlyWhileNoHumanIsLeftFighting() {
    var harness = start(RESTART);
    var alice = harness.loadedPlayer("Alice");
    var bob = harness.loadedPlayer("Bob");
    harness.enter(alice);
    harness.goLive(bob);

    fall(alice);
    assertThat(holdsRestart(alice)).as("Bob still fights").isFalse();
    SndHarness.messages(alice);

    fall(bob);
    assertThat(holdsRestart(alice)).as("the last human fell").isTrue();
    assertThat(holdsRestart(bob)).isTrue();
    assertThat(SndHarness.messages(alice)).anyMatch(m -> m.contains("No player is left fighting"));

    felled(harness.combatant(alice).team().orElseThrow());
    harness.until(() -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.ENDED);
    assertThat(holdsRestart(alice)).as("the match is over").isFalse();
    assertThat(holdsRestart(bob)).isFalse();
  }

  @Test
  void theItemStopsTheMatchAndTheFallenAndTheWatchersJoinTheNext() {
    var harness = start(RESTART);
    var alice = harness.loadedPlayer("Alice");
    var carol = harness.loadedPlayer("Carol");
    harness.goLive(alice);
    var first = harness.snapshot().matchId();
    watch(carol);
    fall(alice);
    var item = requireNonNull(alice.getInventory().getItem(RESTART_SLOT));
    SndHarness.messages(carol);

    harness
        .server
        .getPluginManager()
        .callEvent(
            new PlayerInteractEvent(alice, Action.RIGHT_CLICK_AIR, item, null, BlockFace.SELF));

    awaitMessage(alice, "Alice started a new match.");
    awaitMessage(carol, "Alice started a new match.");
    harness.until(
        () ->
            harness.snapshot().phase() == MatchSnapshot.PhaseKind.LOBBY
                && !harness.snapshot().matchId().equals(first),
        Duration.ofSeconds(30));
    harness.until(() -> harness.inMatch(carol));
    // Alice's belongings went back with the stop; the next lobby takes her once they are saved.
    harness.rejoinAfterSave(alice);
    harness.until(() -> harness.inMatch(alice));
    assertThat(alice.getWorld()).isEqualTo(harness.lobbyWorld);
    assertThat(carol.getWorld()).isEqualTo(harness.lobbyWorld);
  }

  @Test
  void aWatcherRestartsWithTheCommandOnceOnlyBotsFight() {
    var harness = start(RESTART);
    var alice = harness.loadedPlayer("Alice");
    var carol = harness.loadedPlayer("Carol");
    harness.goLive(alice);
    watch(carol);
    fall(alice);

    answer(carol, "snd restart", "Carol started a new match.");

    harness.until(
        () -> harness.snapshot().phase() == MatchSnapshot.PhaseKind.LOBBY, Duration.ofSeconds(30));
    harness.until(() -> harness.inMatch(carol));
  }

  @Test
  void aPlayerStillFightingKeepsTheMatchGoing() {
    var harness = start(RESTART);
    var alice = harness.loadedPlayer("Alice");
    var bob = harness.loadedPlayer("Bob");
    harness.enter(alice);
    harness.goLive(bob);
    fall(alice);

    answer(alice, "snd restart", "A player is still fighting.");

    assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.LIVE);
  }

  @Test
  void theLobbyHasNothingToRestart() {
    var harness = start(RESTART);
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);

    answer(alice, "snd restart", "No match is being fought");

    assertThat(harness.inMatch(alice)).isTrue();
  }

  @Test
  void aFallenMemberAskingToJoinIsPointedToTheRestart() {
    var harness = start(RESTART);
    var alice = harness.loadedPlayer("Alice");
    var bob = harness.loadedPlayer("Bob");
    harness.enter(alice);
    harness.goLive(bob);
    fall(alice);

    assertThat(answer(alice, "snd join", "out of this match"))
        .anyMatch(m -> m.contains("/snd restart") && m.contains("Start new match"));
  }

  @Test
  void withTheFlagOffNothingChanges() {
    var harness = start(TOOLS_ONLY);
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    fall(alice);

    assertThat(holdsRestart(alice)).isFalse();
    answer(alice, "snd restart", "not open yet");
    answer(alice, "snd join", "leave it with /snd leave before watching");
    assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.LIVE);
  }

  @Test
  void aLeaverRejoinsTheirTeamAsASpectatorAndKeepsTheMatchAlive() {
    var harness = start(SndFeatures.NONE);
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    var team = harness.combatant(alice).team().orElseThrow();
    alice.performCommand("snd leave");
    assertThat(harness.inMatch(alice)).isFalse();
    harness.rejoinAfterSave(alice);

    answer(
        alice,
        "snd join",
        "You rejoined " + team.displayName() + " as a spectator until the next match.");

    assertThat(harness.inMatch(alice)).isTrue();
    assertThat(harness.combatant(alice).alive()).isFalse();
    assertThat(harness.combatant(alice).team()).contains(team);
    assertThat(alice.getGameMode()).isEqualTo(GameMode.SPECTATOR);
    assertThat(alice.getWorld()).isEqualTo(harness.rwf);
    // Back as a human, the match outlives the thirty seconds a match without humans gets.
    harness.ticks(1);
    harness.tick(Duration.ofSeconds(31));
    harness.ticks(2);
    assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.LIVE);
  }

  @Test
  void aLeaverWatchingRejoinsUnderTheSnapshotTheyWatchedWith() {
    var harness = start(SndFeatures.NONE);
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    var team = harness.combatant(alice).team().orElseThrow();
    alice.performCommand("snd leave");
    harness.rejoinAfterSave(alice);
    watch(alice);

    answer(alice, "snd join", "You rejoined " + team.displayName());

    assertThat(harness.inMatch(alice)).isTrue();
    assertThat(harness.combatant(alice).alive()).isFalse();
    alice.performCommand("snd leave");
    harness.until(() -> alice.getWorld().equals(harness.overworld));
    assertThat(alice.getInventory().contains(ItemStack.of(Material.DIAMOND, 5))).isTrue();
  }
}
