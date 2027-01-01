package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.escapeIfRequired;
import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.string;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.shepherdjerred.thestorm.mechanics.app.StargateAccess;
import com.shepherdjerred.thestorm.mechanics.app.StargateBook;
import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.Stargate;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateNetwork;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/** Read-only Stargate discovery using the same network authorization as dialing. */
record StargateDirectory(StargateBook book, StargateAccess access, StargatePortals portals) {
  private static final String NETWORK = "network";
  private static final String GATE = "gate";

  void attach(LiteralArgumentBuilder<CommandSourceStack> root) {
    root.then(
        Commands.literal("list")
            .executes(call -> list(call.getSource().getSender()))
            .then(
                networkArgument()
                    .executes(call ->
                        listGates(call.getSource().getSender(), getString(call, NETWORK)))));
    root.then(
        Commands.literal("info")
            .then(
                networkArgument()
                    .then(
                        Commands.argument(GATE, string())
                            .suggests((call, builder) -> {
                              visibleNetwork(call.getSource().getSender(), getString(call, NETWORK))
                                  .stream()
                                  .flatMap(net -> gates(net.id()).stream())
                                  .map(Stargate::name)
                                  .filter(name -> matches(name, builder.getRemainingLowerCase()))
                                  .map(name -> escapeIfRequired(name))
                                  .forEach(builder::suggest);
                              return builder.buildFuture();
                            })
                            .executes(this::info))));
  }

  private RequiredArgumentBuilder<CommandSourceStack, String> networkArgument() {
    return Commands.argument(NETWORK, string())
        .suggests((call, builder) -> {
          visibleNetworks(call.getSource().getSender()).stream()
              .map(StargateNetwork::name)
              .filter(name -> matches(name, builder.getRemainingLowerCase()))
              .map(name -> escapeIfRequired(name))
              .forEach(builder::suggest);
          return builder.buildFuture();
        });
  }

  private static boolean matches(String name, String input) {
    return name.toLowerCase(Locale.ROOT)
        .startsWith(input.startsWith("\"") ? input.substring(1) : input);
  }

  private int list(CommandSender sender) {
    var names = visibleNetworks(sender).stream().map(StargateNetwork::name).toList();
    if (names.isEmpty()) return reply(sender, MechanicsCopy.stargateCommandNoVisibleNetworks(), 0);
    return reply(sender, MechanicsCopy.stargateCommandNetworks(String.join(", ", names)), 1);
  }

  private int listGates(CommandSender sender, String network) {
    var visible = visibleNetwork(sender, network);
    if (visible.isEmpty()) return reply(sender, MechanicsCopy.stargateCommandNoSuchNetwork(), 0);
    var entry = visible.orElseThrow();
    var names = gates(entry.id()).stream().map(Stargate::name).toList();
    if (names.isEmpty())
      return reply(sender, MechanicsCopy.stargateCommandNoGates(entry.name()), 0);
    return reply(
        sender, MechanicsCopy.stargateCommandGates(entry.name(), String.join(", ", names)), 1);
  }

  private int info(CommandContext<CommandSourceStack> call) {
    var sender = call.getSource().getSender();
    var network = visibleNetwork(sender, getString(call, NETWORK));
    if (network.isEmpty()) return reply(sender, MechanicsCopy.stargateCommandNoSuchNetwork(), 0);
    var entry = network.orElseThrow();
    var gate = book.registry().gate(entry.id(), getString(call, GATE));
    if (gate.isEmpty()) return reply(sender, MechanicsCopy.stargateCommandNoSuchGate(), 0);
    var value = gate.orElseThrow();
    var status =
        portals.openAndIntact(value)
            ? MechanicsCopy.stargateCommandGateOpen()
            : MechanicsCopy.stargateCommandGateClosed();
    reply(sender, MechanicsCopy.stargateCommandGateStatus(value.name(), entry.name(), status), 1);
    if (value.fixedDestination() != null) {
      reply(sender, MechanicsCopy.stargatePortalFixedDestination(value.fixedDestination()), 1);
    }
    return 1;
  }

  private List<StargateNetwork> visibleNetworks(CommandSender sender) {
    if (!(sender instanceof Player player) || !portals.enabled() || !book.ready()) return List.of();
    return book.registry().networks().stream()
        .filter(network -> access.mayUse(player, network.access()))
        .sorted(
            java.util.Comparator.comparing(StargateNetwork::name, String.CASE_INSENSITIVE_ORDER))
        .toList();
  }

  private Optional<StargateNetwork> visibleNetwork(CommandSender sender, String name) {
    if (!(sender instanceof Player player) || !portals.enabled() || !book.ready())
      return Optional.empty();
    return book.registry().network(name).filter(network -> access.mayUse(player, network.access()));
  }

  private List<Stargate> gates(UUID network) {
    return book.registry().gates().stream()
        .filter(gate -> gate.networkId().equals(network))
        .sorted(java.util.Comparator.comparing(Stargate::name, String.CASE_INSENSITIVE_ORDER))
        .toList();
  }

  private static int reply(CommandSender sender, String message, int result) {
    sender.sendMessage(Component.text(message));
    return result;
  }
}
