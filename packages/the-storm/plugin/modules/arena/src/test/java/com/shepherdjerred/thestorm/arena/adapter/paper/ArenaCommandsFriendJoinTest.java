package com.shepherdjerred.thestorm.arena.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.mojang.brigadier.CommandDispatcher;
import com.shepherdjerred.thestorm.arena.app.store.LeaderboardStore;
import com.shepherdjerred.thestorm.arena.domain.kit.ClassBook;
import com.shepherdjerred.thestorm.core.players.Friends;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.Test;

/** A bare {@code /arena join} follows a friend into the arena they are playing in. */
final class ArenaCommandsFriendJoinTest {

  private static final UUID PLAYER = UUID.fromString("00000000-0000-0000-0000-0000000000a1");
  private static final UUID FRIEND = UUID.fromString("00000000-0000-0000-0000-0000000000b2");
  private static final UUID OTHER_FRIEND = UUID.fromString("00000000-0000-0000-0000-0000000000c3");

  private final PaperContext context = mock(PaperContext.class);
  private final Arenas arenas = mock(Arenas.class);
  private final Friends friends = mock(Friends.class);
  private final ArenaCommands commands =
      new ArenaCommands(context, arenas, mock(ClassBook.class), mock(LeaderboardStore.class));
  private final ArenaRunner colosseum = runner("colosseum", false);
  private final ArenaRunner rustworks = runner("rustworks", false);

  ArenaCommandsFriendJoinTest() {
    when(arenas.byId("colosseum")).thenReturn(Optional.of(colosseum));
    when(context.friends()).thenReturn(Optional.of(friends));
  }

  @Test
  void aBareJoinGoesToTheArenaAFriendIsIn() throws Exception {
    when(friends.friendsOf(PLAYER)).thenReturn(Set.of(FRIEND));
    when(arenas.of(FRIEND)).thenReturn(Optional.of(rustworks));
    var player = player();

    dispatch(player, "arena join");

    verify(arenas).join(player, rustworks);
    verify(player).sendMessage(any(Component.class));
  }

  @Test
  void theShorthandFollowsAFriendToo() throws Exception {
    when(friends.friendsOf(PLAYER)).thenReturn(Set.of(FRIEND));
    when(arenas.of(FRIEND)).thenReturn(Optional.of(rustworks));
    var player = player();

    dispatch(player, "arena j");

    verify(arenas).join(player, rustworks);
  }

  @Test
  void anExplicitArenaIsNeverOverriddenByAFriend() throws Exception {
    when(friends.friendsOf(PLAYER)).thenReturn(Set.of(FRIEND));
    when(arenas.of(FRIEND)).thenReturn(Optional.of(rustworks));
    when(arenas.byId("colosseum")).thenReturn(Optional.of(colosseum));
    var player = player();

    dispatch(player, "arena join colosseum");

    verify(arenas).join(player, colosseum);
  }

  @Test
  void withNoFriendInAnArenaTheDefaultStillApplies() throws Exception {
    when(friends.friendsOf(PLAYER)).thenReturn(Set.of(FRIEND));
    when(arenas.of(FRIEND)).thenReturn(Optional.empty());
    var player = player();

    dispatch(player, "arena join");

    verify(arenas).join(player, colosseum);
  }

  @Test
  void withoutFriendsTheDefaultStillApplies() throws Exception {
    when(context.friends()).thenReturn(Optional.empty());
    var player = player();

    dispatch(player, "arena join");

    verify(arenas).join(player, colosseum);
    assertThat(commands.tree().getName()).isEqualTo("arena");
  }

  @Test
  void anArenaStillGatheringIsPreferredToOneAlreadyFighting() throws Exception {
    var fighting = runner("abyss", true);
    when(friends.friendsOf(PLAYER)).thenReturn(Set.of(FRIEND, OTHER_FRIEND));
    when(arenas.of(FRIEND)).thenReturn(Optional.of(fighting));
    when(arenas.of(OTHER_FRIEND)).thenReturn(Optional.of(rustworks));
    var player = player();

    dispatch(player, "arena join");

    verify(arenas).join(player, rustworks);
    verify(arenas, never()).join(player, fighting);
  }

  private void dispatch(Player player, String input) throws Exception {
    var dispatcher = new CommandDispatcher<CommandSourceStack>();
    dispatcher.getRoot().addChild(commands.tree());
    var source = mock(CommandSourceStack.class);
    when(source.getSender()).thenReturn(player);
    dispatcher.execute(input, source);
  }

  private static Player player() {
    var player = mock(Player.class);
    when(player.getUniqueId()).thenReturn(PLAYER);
    when(player.hasPermission(ArenaPermissions.PLAY)).thenReturn(true);
    return player;
  }

  private static ArenaRunner runner(String id, boolean running) {
    var runner = mock(ArenaRunner.class);
    when(runner.id()).thenReturn(id);
    when(runner.running()).thenReturn(running);
    return runner;
  }
}
