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
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.core.world.WorldExits;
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
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandMap;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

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
    var captured = registerCommands(fixture.hub);

    // Every label is its own command, so each can replace another plugin's command.
    assertThat(captured.keySet())
        .containsExactlyInAnyOrder("worlds", "travel", "worldlist", "mv", "mvtp", "mvl", "mvlist");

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

  @Test
  void travelOutOfASealedWorldNamesItsExitWhenItHasOne() throws Exception {
    var fixture = fixture();
    var dispatcher = dispatcher(registerCommands(fixture.hub));

    var creative = mock(World.class);
    when(creative.getName()).thenReturn("creative");
    var arena = mock(World.class);
    when(arena.getName()).thenReturn("arena");
    fixture.sealed.seal("creative");
    fixture.sealed.seal("arena");
    fixture.exits.register(
        "creative",
        new WorldExits.Exit() {
          @Override
          public void leave(Player player) {
            throw new AssertionError("travel must not take the exit itself");
          }

          @Override
          public Component hint() {
            return Component.text("Type /creative leave to go back.");
          }
        });

    var builder = mock(Player.class);
    when(builder.getWorld()).thenReturn(creative);
    dispatcher.execute("worlds skylands", source(builder));
    var toBuilder = ArgumentCaptor.forClass(Component.class);
    verify(builder).sendMessage(toBuilder.capture());
    assertThat(plain(toBuilder.getValue()))
        .isEqualTo("You can't travel out of this world. Type /creative leave to go back.");

    var fighter = mock(Player.class);
    when(fighter.getWorld()).thenReturn(arena);
    dispatcher.execute("worlds skylands", source(fighter));
    var toFighter = ArgumentCaptor.forClass(Component.class);
    verify(fighter).sendMessage(toFighter.capture());
    assertThat(plain(toFighter.getValue())).isEqualTo("You can't travel out of this world.");
  }

  @Test
  void aGeneratedWorldThatStaysClosedTellsTheTravellerWhy() throws Exception {
    var fixture = fixture(true);
    var player = mock(Player.class);
    when(player.getName()).thenReturn("alice");
    var hub = mock(World.class);
    when(hub.getName()).thenReturn("world");
    when(player.getWorld()).thenReturn(hub);

    dispatcher(registerCommands(fixture.hub)).execute("worlds skylands", source(player));

    var said = ArgumentCaptor.forClass(Component.class);
    verify(player).sendMessage(said.capture());
    assertThat(plain(said.getValue())).isEqualTo("Under repair");
  }

  private static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  private record Fixture(
      TravelHub hub,
      RtpFlow flow,
      Server server,
      CommandMap commandMap,
      Dialog dialog,
      SealedWorlds sealed,
      WorldExits exits) {}

  private static Fixture fixture() {
    return fixture(false);
  }

  private static Fixture fixture(boolean closed) {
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
    if (closed) {
      var generated = new GeneratedWorlds();
      generated.missing("skylands");
      services.provide(GeneratedWorlds.class, generated);
      var entry = new WorldEntry();
      entry.restrict(
          "skylands",
          _ -> Optional.of(new WorldEntry.Refusal(Component.text("Under repair"), true)));
      services.provide(WorldEntry.class, entry);
    } else {
      var skylands = mock(World.class);
      when(server.getWorld("skylands")).thenReturn(skylands);
    }
    when(wildWorlds.named("frontier"))
        .thenReturn(Optional.of(new WildWorld("frontier", true, 0, 0)));

    services.provide(TeleportTravel.class, mock(TeleportTravel.class));
    services.provide(ChunkTickets.class, mock(ChunkTickets.class));
    var sealed = new SealedWorlds();
    var exits = new WorldExits();
    services.provide(SealedWorlds.class, sealed);
    services.provide(WorldExits.class, exits);
    services.provide(WildWorlds.class, wildWorlds);

    var config =
        new TravelConfig(
            "world",
            List.of(
                new TravelDestination(
                    "frontier", "Frontier", "Main survival world", "frontier", "rtp"),
                new TravelDestination(
                    "skylands", "Skylands", "Islands in the sky", "skylands", "spawn")),
            List.of());
    var dialog = mock(Dialog.class);
    var hub = new TravelHub(context, config, flow, dialog);
    return new Fixture(hub, flow, server, commandMap, dialog, sealed, exits);
  }

  private static Map<String, LiteralCommandNode<CommandSourceStack>> registerCommands(
      TravelHub hub) {
    var captured = new HashMap<String, LiteralCommandNode<CommandSourceStack>>();
    var registrar = mock(Commands.class);
    doAnswer(
            invocation -> {
              LiteralCommandNode<CommandSourceStack> node = invocation.getArgument(0);
              captured.put(node.getName(), node);
              return Set.of(node.getName());
            })
        .when(registrar)
        .register(any(), eq("Open the world travel menu or travel straight to a world."));
    hub.register(CatalogCommands.load(TravelHubMvTest.class.getClassLoader()).on(registrar));
    return captured;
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
