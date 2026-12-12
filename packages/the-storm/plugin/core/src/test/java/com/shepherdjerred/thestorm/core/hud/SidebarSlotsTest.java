package com.shepherdjerred.thestorm.core.hud;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.hud.SidebarSlots.Owner;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class SidebarSlotsTest {
  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void matchThenArenaThenQuestAndThePreviousBoardReappearInOrder() {
    var server = MockBukkit.mock();
    var player = server.addPlayer();
    var boards = server.getScoreboardManager();
    var previous = boards.getNewScoreboard();
    var quests = boards.getNewScoreboard();
    var arena = boards.getNewScoreboard();
    var match = boards.getNewScoreboard();
    var slots = new SidebarSlots(ignored -> true);
    player.setScoreboard(previous);

    slots.show(player, Owner.QUEST, quests);
    assertThat(player.getScoreboard()).isSameAs(quests);
    slots.show(player, Owner.ARENA, arena);
    assertThat(player.getScoreboard()).isSameAs(arena);
    slots.show(player, Owner.RWF, match);
    assertThat(player.getScoreboard()).isSameAs(match);

    slots.hide(player, Owner.RWF, match);
    assertThat(player.getScoreboard()).isSameAs(arena);
    slots.hide(player, Owner.ARENA, arena);
    assertThat(player.getScoreboard()).isSameAs(quests);
    slots.hide(player, Owner.QUEST, quests);
    assertThat(player.getScoreboard()).isSameAs(previous);
  }

  @Test
  void anOldLeaseCannotClearItsReplacementOrAnotherPluginsBoard() {
    var server = MockBukkit.mock();
    var player = server.addPlayer();
    var boards = server.getScoreboardManager();
    var first = boards.getNewScoreboard();
    var latest = boards.getNewScoreboard();
    var other = boards.getNewScoreboard();
    var slots = new SidebarSlots(ignored -> true);

    slots.show(player, Owner.ARENA, first);
    slots.show(player, Owner.ARENA, latest);
    slots.hide(player, Owner.ARENA, first);
    assertThat(player.getScoreboard()).isSameAs(latest);
    player.setScoreboard(other);
    slots.hide(player, Owner.ARENA, latest);
    assertThat(player.getScoreboard()).isSameAs(other);
  }

  @Test
  void questVisibilityPreservesTheRequestAndDoesNotHideMatchTeams() {
    var server = MockBukkit.mock();
    var player = server.addPlayer();
    var boards = server.getScoreboardManager();
    var previous = player.getScoreboard();
    var quests = boards.getNewScoreboard();
    var match = boards.getNewScoreboard();
    var questVisible = new AtomicBoolean(false);
    var slots = new SidebarSlots(ignored -> questVisible.get());

    slots.show(player, Owner.QUEST, quests);
    assertThat(player.getScoreboard()).isSameAs(previous);
    slots.show(player, Owner.RWF, match);
    questVisible.set(true);
    slots.refresh(player.getUniqueId());
    assertThat(player.getScoreboard()).isSameAs(match);
    slots.hide(player, Owner.RWF, match);
    assertThat(player.getScoreboard()).isSameAs(quests);
    slots.close();
    assertThat(player.getScoreboard()).isSameAs(previous);
  }

  @Test
  void aCitizensBodyReplacementKeepsTheOriginalBoardForRelease() {
    var server = MockBukkit.mock();
    var original = server.addPlayer();
    var boards = server.getScoreboardManager();
    var previous = boards.getNewScoreboard();
    var match = boards.getNewScoreboard();
    var slots = new SidebarSlots(ignored -> true);
    original.setScoreboard(previous);
    slots.show(original, Owner.RWF, match);

    var replacement = new PlayerMock(server, original.getName(), original.getUniqueId());
    replacement.setScoreboard(match);
    slots.hide(replacement, Owner.RWF, match);
    assertThat(replacement.getScoreboard()).isSameAs(previous);
  }
}
