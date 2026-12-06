package com.shepherdjerred.thestorm.qol.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.essentials.app.TeleportTravel;
import com.shepherdjerred.thestorm.qol.domain.travel.TravelConfig;
import com.shepherdjerred.thestorm.qol.domain.travel.TravelDestination;
import com.shepherdjerred.thestorm.world.app.WildWorld;
import com.shepherdjerred.thestorm.world.app.WildWorlds;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import io.papermc.paper.dialog.Dialog;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandMap;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;
import org.junit.jupiter.api.Test;

final class TravelHubMvTest {

  @Test
  void multiverseAdminCheckAllowsConsoleOpsAndMultiversePermissionsOnly() {
    var console = mock(CommandSender.class);
    assertThat(TravelHub.isMultiverseAdmin(console)).isTrue();

    var regular = mock(Player.class);
    assertThat(TravelHub.isMultiverseAdmin(regular)).isFalse();

    var op = mock(Player.class);
    when(op.isOp()).thenReturn(true);
    assertThat(TravelHub.isMultiverseAdmin(op)).isTrue();

    var mvAdmin = mock(Player.class);
    when(mvAdmin.hasPermission("multiverse.core.list.worlds")).thenReturn(true);
    assertThat(TravelHub.isMultiverseAdmin(mvAdmin)).isTrue();
  }

  @Test
  void registersWorldsAliasesAndMultiverseCompatibilityCommands() throws Exception {
    var fixture = fixture();
    var captured = new HashMap<String, LiteralCommandNode<CommandSourceStack>>();
    var registrar = mock(Commands.class);

    doAnswer(
            invocation -> {
              LiteralCommandNode<CommandSourceStack> node = invocation.getArgument(0);
              captured.put(node.getName(), node);
              return Set.of(node.getName());
            })
        .when(registrar)
        .register(any(), eq("Travel to another world"), eq(List.of("travel", "worldlist")));
    doAnswer(
            invocation -> {
              LiteralCommandNode<CommandSourceStack> node = invocation.getArgument(0);
              captured.put(node.getName(), node);
              return Set.of(node.getName());
            })
        .when(registrar)
        .register(any(), eq("Travel to another world"));

    fixture.hub.register(registrar);

    assertThat(captured.keySet())
        .containsExactlyInAnyOrder("worlds", "mv", "mvtp", "mvl", "mvlist");

    var dispatcher = dispatcher(captured);
    var player = mock(Player.class);
    var playerSource = source(player);

    dispatcher.execute("mv", playerSource);
    verify(player).showDialog(fixture.dialog);

    dispatcher.execute("mv list", playerSource);
    verify(player, times(2)).showDialog(fixture.dialog);

    dispatcher.execute("mvl", playerSource);
    verify(player, times(3)).showDialog(fixture.dialog);

    dispatcher.execute("mv tp frontier", playerSource);
    verify(fixture.flow).start(player, "frontier", Optional.empty());

    dispatcher.execute("mvtp frontier", playerSource);
    verify(fixture.flow, times(2)).start(player, "frontier", Optional.empty());

    dispatcher.execute("worlds spawn", playerSource);
    verify(player).performCommand("spawn");

    var console = mock(CommandSender.class);
    var consoleSource = source(console);
    var mvCmd = mock(Command.class);
    when(fixture.commandMap.getCommand("multiverse-core:mv")).thenReturn(mvCmd);
    when(fixture.server.dispatchCommand(console, "multiverse-core:mv list")).thenReturn(true);
    when(fixture.server.dispatchCommand(console, "multiverse-core:mv info frontier"))
        .thenReturn(true);

    dispatcher.execute("mv list", consoleSource);
    verify(fixture.server).dispatchCommand(console, "multiverse-core:mv list");

    dispatcher.execute("mv info frontier", consoleSource);
    verify(fixture.server).dispatchCommand(console, "multiverse-core:mv info frontier");
  }

  private record Fixture(
      TravelHub hub, RtpFlow flow, Server server, CommandMap commandMap, Dialog dialog) {}

  private static Fixture fixture() {
    var context = mock(ModuleContext.class);
    var plugin = mock(Plugin.class);
    var server = mock(Server.class);
    var commandMap = mock(CommandMap.class);
    var services = new Services();
    var world = mock(World.class);
    var frontier = mock(World.class);
    var wildWorlds = mock(WildWorlds.class);
    var flow = mock(RtpFlow.class);

    when(context.plugin()).thenReturn(plugin);
    when(context.services()).thenReturn(services);
    when(plugin.getServer()).thenReturn(server);
    when(server.getCommandMap()).thenReturn(commandMap);
    when(server.getWorld("world")).thenReturn(world);
    when(server.getWorld("frontier")).thenReturn(frontier);
    when(wildWorlds.named("frontier"))
        .thenReturn(Optional.of(new WildWorld("frontier", true, 0, 0)));

    services.provide(TeleportTravel.class, mock(TeleportTravel.class));
    services.provide(ChunkTickets.class, mock(ChunkTickets.class));
    services.provide(SealedWorlds.class, new SealedWorlds());
    services.provide(WildWorlds.class, wildWorlds);

    var config =
        new TravelConfig(
            "world",
            List.of(
                new TravelDestination(
                    "frontier", "Frontier", "Main survival world", "frontier", "rtp")),
            List.of());
    var dialog = mock(Dialog.class);
    var hub = new TravelHub(context, config, flow, dialog);
    return new Fixture(hub, flow, server, commandMap, dialog);
  }

  private static CommandDispatcher<CommandSourceStack> dispatcher(
      Map<String, LiteralCommandNode<CommandSourceStack>> nodes) {
    var dispatcher = new CommandDispatcher<CommandSourceStack>();
    nodes.values().forEach(dispatcher.getRoot()::addChild);
    return dispatcher;
  }

  private static CommandSourceStack source(CommandSender sender) {
    var source = mock(CommandSourceStack.class);
    when(source.getSender()).thenReturn(sender);
    return source;
  }
}
