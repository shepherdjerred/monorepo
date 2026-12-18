package com.shepherdjerred.thestorm.snd;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.snd.app.BotCheats;
import com.shepherdjerred.thestorm.snd.app.SndFeatures;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot.CombatantView;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot.PhaseKind;
import java.nio.file.Path;
import java.time.Duration;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.Action;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerInteractEvent;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * The host's bot cheats submenu, driven through its menu events: each toggle flips one cheat, a
 * choice made after the vote closed freezes into the next round's draft, and nothing of it shows
 * while the flag is off.
 */
final class SndCheatsMenuTest {
  private static final int CHEATS = 16;
  private static final int SUPERHUMAN = 10;
  private static final int WALLHACKS = 12;
  private static final int STAT_BUFFS = 14;
  private static final int NO_HELPERS = 16;
  private static final int BACK = 22;

  @TempDir Path directory;
  private @Nullable SndHarness running;

  private SndHarness start(boolean cheats) {
    var harness = SndHarness.prepare(directory);
    running = harness;
    harness.features =
        new SndFeatures(true, true, true, true, true, true, true, true, false, false, cheats);
    return harness.enable(directory);
  }

  @AfterEach
  void stop() {
    if (running != null) {
      running.close();
    }
  }

  private static void open(SndHarness harness, PlayerMock player) {
    var item = requireNonNull(player.getInventory().getItem(6));
    harness
        .server
        .getPluginManager()
        .callEvent(
            new PlayerInteractEvent(player, Action.RIGHT_CLICK_AIR, item, null, BlockFace.SELF));
    assertThat(player.getOpenInventory().getTopInventory().getSize()).isEqualTo(27);
  }

  private static @Nullable String label(PlayerMock player, int slot) {
    var item = player.getOpenInventory().getTopInventory().getItem(slot);
    return item == null
        ? null
        : PlainTextComponentSerializer.plainText()
            .serialize(requireNonNull(item.getItemMeta().displayName()));
  }

  private static void click(SndHarness harness, PlayerMock player, int slot) {
    var event =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            slot,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    harness.server.getPluginManager().callEvent(event);
    assertThat(event.isCancelled()).isTrue();
    harness.ticks(2);
  }

  @Test
  void eachToggleFlipsOnlyItsOwnCheat() {
    var harness = start(true);
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    open(harness, alice);
    assertThat(label(alice, CHEATS)).isEqualTo("Bot cheats: none");
    click(harness, alice, CHEATS);
    assertThat(label(alice, 4)).isEqualTo("Bot cheats");
    assertThat(label(alice, SUPERHUMAN)).isEqualTo("Superhuman reflexes: Off");
    assertThat(label(alice, WALLHACKS)).isEqualTo("Wallhacks: Off");
    assertThat(label(alice, STAT_BUFFS)).isEqualTo("Stat buffs: Off");
    assertThat(label(alice, NO_HELPERS)).isEqualTo("No human helpers: Off");

    click(harness, alice, WALLHACKS);
    assertThat(label(alice, WALLHACKS)).isEqualTo("Wallhacks: On");
    assertThat(label(alice, SUPERHUMAN)).isEqualTo("Superhuman reflexes: Off");
    assertThat(label(alice, STAT_BUFFS)).isEqualTo("Stat buffs: Off");
    assertThat(label(alice, NO_HELPERS)).isEqualTo("No human helpers: Off");

    click(harness, alice, NO_HELPERS);
    click(harness, alice, WALLHACKS);
    assertThat(label(alice, WALLHACKS)).isEqualTo("Wallhacks: Off");
    assertThat(label(alice, NO_HELPERS)).isEqualTo("No human helpers: On");

    click(harness, alice, BACK);
    assertThat(label(alice, CHEATS)).isEqualTo("Bot cheats: No human helpers");
  }

  @Test
  void onlyTheHostTogglesCheats() {
    var harness = start(true);
    var alice = harness.loadedPlayer("Alice");
    var bob = harness.loadedPlayer("Bob");
    harness.enter(alice);
    harness.enter(bob);
    open(harness, bob);
    click(harness, bob, CHEATS);
    assertThat(label(bob, 4)).isEqualTo("Bot cheats");
    click(harness, bob, STAT_BUFFS);
    assertThat(label(bob, STAT_BUFFS)).isEqualTo("Stat buffs: Off");
    open(harness, alice);
    click(harness, alice, CHEATS);
    click(harness, alice, STAT_BUFFS);
    assertThat(label(alice, STAT_BUFFS)).isEqualTo("Stat buffs: On");
  }

  @Test
  void cheatsChosenAfterTheVoteClosedFreezeIntoTheNextRoundsDraft() {
    var harness = start(true);
    var alice = harness.loadedPlayer("Alice");
    // The harness offers one map, so its vote closes, and this round's draft freezes, as Alice
    // enters.
    harness.enter(alice);
    harness.until(() -> harness.bots.lastDraft().isPresent());
    var first = harness.bots.lastDraft().orElseThrow();
    assertThat(first.cheats()).isEqualTo(BotCheats.NONE);
    open(harness, alice);
    click(harness, alice, CHEATS);
    click(harness, alice, SUPERHUMAN);
    click(harness, alice, STAT_BUFFS);
    assertThat(label(alice, SUPERHUMAN)).isEqualTo("Superhuman reflexes: On");
    assertThat(harness.bots.lastDraft().orElseThrow()).isEqualTo(first);

    alice.closeInventory();

    winTheRound(harness, alice);
    harness.until(
        () -> !harness.bots.lastDraft().orElseThrow().matchId().equals(first.matchId()),
        Duration.ofSeconds(20));
    assertThat(harness.bots.lastDraft().orElseThrow().cheats())
        .isEqualTo(new BotCheats(true, false, true, false));
  }

  private static void tickUntil(SndHarness harness, PhaseKind phase, int seconds) {
    for (var i = 0; i < seconds && harness.snapshot().phase() != phase; i++) {
      harness.tick(Duration.ofSeconds(1));
    }
    harness.until(() -> harness.snapshot().phase() == phase);
  }

  /**
   * Plays Alice's round to a win and carries her into the next match's lobby, as {@code
   * SndExperienceTest} does.
   */
  private static void winTheRound(SndHarness harness, PlayerMock alice) {
    harness.until(() -> harness.snapshot().phase() == PhaseKind.COUNTDOWN);
    harness.letBotsArrive();
    tickUntil(harness, PhaseKind.PREVIEW, 40);
    tickUntil(harness, PhaseKind.FREEZE, 11);
    tickUntil(harness, PhaseKind.LIVE, 6);
    harness.lookAround(alice);
    var first = harness.snapshot().matchId();
    var mine = harness.combatant(alice).team().orElseThrow();
    harness.tick(Duration.ofSeconds(61));
    for (var bot : harness.bots.spawned()) {
      var view = harness.snapshot().combatant(harness.bots.idOf(bot).orElseThrow());
      if (view.flatMap(CombatantView::team).filter(team -> !team.equals(mine)).isPresent()) {
        bot.setHealth(0);
      }
    }
    harness.until(() -> harness.snapshot().phase() == PhaseKind.ENDED);
    for (var i = 0; i < 40 && harness.snapshot().matchId().equals(first); i++) {
      harness.tick(Duration.ofSeconds(1));
    }
    harness.until(() -> !harness.snapshot().matchId().equals(first));
    assertThat(harness.inMatch(alice)).isTrue();
  }

  @Test
  void withTheFlagOffThereIsNoCheatsEntryAndDraftsStayFair() {
    var harness = start(false);
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    open(harness, alice);
    assertThat(label(alice, CHEATS)).isNull();
    click(harness, alice, CHEATS);
    assertThat(label(alice, 4)).isEqualTo("Host: Alice");
    harness.until(() -> harness.bots.lastDraft().isPresent());
    assertThat(harness.bots.lastDraft().orElseThrow().cheats()).isEqualTo(BotCheats.NONE);
  }

  @Test
  void anOperatorSetsCheatsByCommandOnlyWhileTheFlagIsOn() {
    var harness = start(true);
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    harness.until(() -> harness.bots.lastDraft().isPresent());
    var first = harness.bots.lastDraft().orElseThrow();
    alice.setOp(true);
    SndHarness.messages(alice);
    alice.performCommand("snd admin settings cheats wallhacks on");
    assertThat(SndHarness.messages(alice))
        .anyMatch(line -> line.contains("Wallhacks on from the next round"));
    alice.performCommand("snd admin status");
    assertThat(SndHarness.messages(alice))
        .anyMatch(line -> line.endsWith("Bot cheats: none, host selected: Wallhacks (next round)"));
    assertThat(harness.bots.lastDraft().orElseThrow()).isEqualTo(first);
  }

  @Test
  void theCommandRefusesWhileTheFlagIsOff() {
    var harness = start(false);
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    alice.setOp(true);
    SndHarness.messages(alice);
    alice.performCommand("snd admin settings cheats wallhacks on");
    assertThat(SndHarness.messages(alice))
        .anyMatch(
            line -> line.contains("Bot cheats need host settings and the bot cheats flag on"));
    harness.until(() -> harness.bots.lastDraft().isPresent());
    assertThat(harness.bots.lastDraft().orElseThrow().cheats()).isEqualTo(BotCheats.NONE);
  }
}
