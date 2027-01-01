package com.shepherdjerred.thestorm.arena.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.mojang.brigadier.CommandDispatcher;
import com.shepherdjerred.thestorm.arena.app.store.LeaderboardStore;
import com.shepherdjerred.thestorm.arena.domain.arena.ArenaDefinition;
import com.shepherdjerred.thestorm.arena.domain.kit.ClassBook;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.Test;

final class ArenaCommandsAliasTest {
  private final PaperContext context = mock(PaperContext.class);
  private final Arenas arenas = mock(Arenas.class);
  private final ArenaAdmissions admissions = mock(ArenaAdmissions.class);
  private final ClassBook classes = mock(ClassBook.class);
  private final LeaderboardStore leaderboard = mock(LeaderboardStore.class);
  private final ArenaCommands commands = new ArenaCommands(context, arenas, classes, leaderboard);

  @Test
  void registersMobArenaRootAliasesAndSubcommandShorthands() {
    var registrar = mock(Commands.class);

    commands.register(
        com.shepherdjerred.thestorm.core.commands.CatalogCommands.load(getClass().getClassLoader())
            .on(registrar));

    verify(registrar)
        .register(any(), eq("Join, play or spectate Mob Arena."), eq(List.of("ma", "mobarena")));

    var children = commands.tree().getChildren().stream().map(node -> node.getName()).toList();
    assertThat(children)
        .contains(
            "join",
            "j",
            "spec",
            "s",
            "spectate",
            "leave",
            "l",
            "class",
            "c",
            "kit",
            "ready",
            "r",
            "list",
            "arenas",
            "top",
            "lb",
            "leaderboard",
            "start",
            "forcestart",
            "stop",
            "forceend",
            "end");
  }

  @Test
  void joinShorthandWithoutArenaDefaultsToColosseum() throws Exception {
    var colosseum = mock(ArenaRunner.class);
    when(arenas.byId("colosseum")).thenReturn(Optional.of(colosseum));
    var player = playerWith(ArenaPermissions.PLAY);

    dispatch(player, "arena j");

    verify(admissions).join(player, colosseum);
  }

  @Test
  void joinShorthandWithExplicitArenaJoinsThatArena() throws Exception {
    var rustworks = mock(ArenaRunner.class);
    when(arenas.byId("rustworks")).thenReturn(Optional.of(rustworks));
    var player = playerWith(ArenaPermissions.PLAY);

    dispatch(player, "arena j rustworks");

    verify(admissions).join(player, rustworks);
  }

  @Test
  void joinWithoutArenaListsArenasWhenColosseumIsAbsentAndMultipleExist() throws Exception {
    var one = runner("alpha", "Alpha");
    var two = runner("beta", "Beta");
    when(arenas.byId("colosseum")).thenReturn(Optional.empty());
    when(arenas.all()).thenReturn(List.of(one, two));
    var player = playerWith(ArenaPermissions.PLAY);

    dispatch(player, "arena join");

    verify(admissions, never()).join(any(), any());
    verify(player, atLeastOnce()).sendMessage(any(Component.class));
  }

  @Test
  void specShorthandWithoutArenaDefaultsToColosseum() throws Exception {
    var colosseum = mock(ArenaRunner.class);
    when(arenas.byId("colosseum")).thenReturn(Optional.of(colosseum));
    var player = playerWith(ArenaPermissions.SPECTATE);

    dispatch(player, "arena s");

    verify(admissions).spectate(player, colosseum);
  }

  private void dispatch(Player player, String input) throws Exception {
    when(arenas.admissions()).thenReturn(admissions);
    dispatch(commands, player, input);
  }

  static void dispatch(ArenaCommands commands, Player player, String input) throws Exception {
    var dispatcher = new CommandDispatcher<CommandSourceStack>();
    dispatcher.getRoot().addChild(commands.tree());
    var source = mock(CommandSourceStack.class);
    when(source.getSender()).thenReturn(player);
    dispatcher.execute(input, source);
  }

  private static Player playerWith(String permission) {
    var player = mock(Player.class);
    when(player.hasPermission(permission)).thenReturn(true);
    return player;
  }

  private static ArenaRunner runner(String id, String name) {
    var runner = mock(ArenaRunner.class);
    var world = mock(ArenaWorld.class);
    var definition = mock(ArenaDefinition.class);
    when(runner.id()).thenReturn(id);
    when(runner.world()).thenReturn(world);
    when(runner.members()).thenReturn(Set.of());
    when(world.definition()).thenReturn(definition);
    when(definition.id()).thenReturn(id);
    when(definition.name()).thenReturn(name);
    return runner;
  }
}
