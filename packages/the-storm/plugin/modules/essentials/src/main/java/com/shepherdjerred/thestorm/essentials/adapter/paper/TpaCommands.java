package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.mojang.brigadier.arguments.LongArgumentType.longArg;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;

import com.mojang.brigadier.arguments.LongArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Nicknames;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.essentials.app.TpaDesk;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import com.shepherdjerred.thestorm.essentials.domain.place.DurationText;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import com.shepherdjerred.thestorm.essentials.domain.tpa.TpaError;
import com.shepherdjerred.thestorm.essentials.domain.tpa.TpaRequest;
import com.shepherdjerred.thestorm.essentials.domain.tpa.TpaSelector;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/**
 * {@code /tpa}, {@code /tpahere}, {@code /tpaccept}, {@code /tpdeny} and {@code /tptoggle}. The
 * player who asks pays when the request is accepted. The clickable buttons name the exact request
 * (requester and id), so a requester cannot swap a {@code /tpa} for a {@code /tpahere} under the
 * target's click.
 */
final class TpaCommands {

  private static final String PLAYER = "player";
  private static final String ID = "id";

  private final PaperRuntime runtime;
  private final TeleportFlow flow;
  private final TpaDesk desk;
  private final Duration timeout;
  private final com.shepherdjerred.thestorm.core.expansion.ManagedGameplay flags;
  private final Services services;

  record Rollout(
      Duration timeout, com.shepherdjerred.thestorm.core.expansion.ManagedGameplay flags) {}

  /** Rollout plus the services a named player is resolved from. */
  record Scope(Rollout rollout, Services services) {}

  TpaCommands(PaperRuntime runtime, TeleportFlow flow, TpaDesk desk, Scope scope) {
    this.runtime = runtime;
    this.flow = flow;
    this.desk = desk;
    this.timeout = scope.rollout().timeout();
    this.flags = scope.rollout().flags();
    this.services = scope.services();
  }

  private Optional<Player> named(String token) {
    return PlayerHandles.online(runtime.server(), services.find(Nicknames.class), token);
  }

  void register(Commands commands) {
    commands.register(
        request("tpa", TpaRequest.Direction.TO_TARGET).build(),
        EssentialsCopy.commandTpaDescription(),
        List.of("call", "tpask"));
    commands.register(
        request("tpahere", TpaRequest.Direction.TO_REQUESTER).build(),
        EssentialsCopy.commandTpahereDescription());
    commands.register(
        answer("tpaccept", true).build(),
        EssentialsCopy.commandTpacceptDescription(),
        List.of("tpyes"));
    commands.register(
        answer("tpdeny", false).build(),
        EssentialsCopy.commandTpdenyDescription(),
        List.of("tpno"));
    commands.register(
        literal("tptoggle")
            .requires(Cmd.permission(EssentialsPermissions.TPA))
            .executes(context -> Cmd.asPlayer(context, this::toggle))
            .build(),
        EssentialsCopy.commandTptoggleDescription(),
        List.of("tpatoggle"));
  }

  /** Tells both players about requests that lapsed. Runs periodically on the main thread. */
  void expire() {
    for (var request : desk.expire()) {
      online(request.requester())
          .ifPresent(p -> Say.info(p, Say.TELEPORT, EssentialsCopy.tpaExpiredRequester()));
      online(request.target())
          .ifPresent(p -> Say.info(p, Say.TELEPORT, EssentialsCopy.tpaExpiredTarget()));
    }
  }

  private LiteralArgumentBuilder<CommandSourceStack> request(
      String name, TpaRequest.Direction direction) {
    return literal(name)
        .requires(Cmd.permission(EssentialsPermissions.TPA))
        .executes(context ->
            Cmd.asPlayer(
                context,
                player ->
                    player.sendMessage(
                        Component.text(EssentialsCopy.tpaUsage(name))
                            .append(TeleportInfoCommands.help(TeleportKind.TPA)))))
        .then(
            argument(PLAYER, word())
                .suggests(Cmd.onlinePlayers(runtime.server()))
                .executes(context ->
                    Cmd.asPlayer(
                        context, player -> send(player, Cmd.string(context, PLAYER), direction))));
  }

  private LiteralArgumentBuilder<CommandSourceStack> answer(String name, boolean accept) {
    return literal(name)
        .requires(Cmd.permission(EssentialsPermissions.TPA))
        .executes(
            context -> Cmd.asPlayer(context, player -> answer(player, Optional.empty(), accept)))
        .then(
            argument(PLAYER, word())
                .suggests(Cmd.onlinePlayers(runtime.server()))
                .executes(context ->
                    Cmd.asPlayer(
                        context,
                        player ->
                            answerFrom(
                                player, Cmd.string(context, PLAYER), Optional.empty(), accept)))
                .then(
                    argument(ID, longArg(1))
                        .executes(context ->
                            Cmd.asPlayer(
                                context,
                                player ->
                                    answerFrom(
                                        player,
                                        Cmd.string(context, PLAYER),
                                        Optional.of(LongArgumentType.getLong(context, ID)),
                                        accept)))));
  }

  private void toggle(Player player) {
    if (desk.toggle(player.getUniqueId())) {
      Say.success(player, Say.TELEPORT, EssentialsCopy.tpaToggleOn());
    } else {
      Say.info(player, Say.TELEPORT, EssentialsCopy.tpaToggleOff());
    }
  }

  private void send(Player requester, String targetName, TpaRequest.Direction direction) {
    var target = named(targetName).orElse(null);
    if (target == null
        || !com.shepherdjerred.thestorm.core.players.PlayerVisibility.visibleTo(
            requester, target)) {
      Say.error(requester, Say.TELEPORT, EssentialsCopy.tpaPlayerNotOnline(targetName));
      return;
    }
    switch (desk.send(requester.getUniqueId(), target.getUniqueId(), direction)) {
      case Result.Ok<TpaRequest, TpaError>(var request) -> {
        Say.success(
            requester,
            Say.TELEPORT,
            EssentialsCopy.tpaSent(target.getName(), DurationText.format(timeout)));
        if (desk.automatic(target.getUniqueId())
            && target.hasPermission("thestorm.essentials.tpauto")) {
          runtime.onMain(
              flags.enabled(
                  com.shepherdjerred.thestorm.core.expansion.ManagedGameplay.STAFF,
                  target.getUniqueId()),
              "automatic request acceptance",
              enabled -> {
                if (enabled
                    && target.isOnline()
                    && target.hasPermission("thestorm.essentials.tpauto")
                    && desk.automatic(target.getUniqueId()))
                  answer(
                      target,
                      Optional.of(new TpaSelector.Exact(requester.getUniqueId(), request.id())),
                      true);
                else notifyTarget(target, requester, request);
              },
              _ -> notifyTarget(target, requester, request));
        } else notifyTarget(target, requester, request);
      }
      case Result.Err<TpaRequest, TpaError>(var error) ->
          Say.error(requester, Say.TELEPORT, describe(error));
    }
  }

  private void notifyTarget(Player target, Player requester, TpaRequest request) {
    var template =
        switch (request.direction()) {
          case TO_TARGET -> EssentialsCopy.richTpaRequestToTarget();
          case TO_REQUESTER -> EssentialsCopy.richTpaRequestToRequester();
        };
    var exact = requester.getName() + " " + request.id();
    target.sendMessage(
        HouseStyle.info(
            Say.TELEPORT,
            MiniCopy.render(
                template,
                MiniCopy.text("requester", requester.getName()),
                MiniCopy.component(
                    "accept",
                    button(
                        EssentialsCopy.tpaButtonAccept(),
                        "/tpaccept " + exact,
                        NamedTextColor.GREEN)),
                MiniCopy.component(
                    "deny",
                    button(
                        EssentialsCopy.tpaButtonDeny(), "/tpdeny " + exact, NamedTextColor.RED)))));
  }

  private void answerFrom(Player target, String requesterName, Optional<Long> id, boolean accept) {
    var requester = named(requesterName).orElse(null);
    if (requester == null) {
      Say.error(target, Say.TELEPORT, EssentialsCopy.tpaPlayerNotOnline(requesterName));
      return;
    }
    var from = requester.getUniqueId();
    answer(
        target,
        Optional.of(
            id.<TpaSelector>map(n -> new TpaSelector.Exact(from, n))
                .orElseGet(() -> new TpaSelector.From(from))),
        accept);
  }

  private void answer(Player target, Optional<TpaSelector> selector, boolean accept) {
    var chosen = selector.orElseGet(TpaSelector.Newest::new);
    switch (desk.peek(target.getUniqueId(), chosen)) {
      case Result.Err<TpaRequest, TpaError>(var error) ->
          Say.error(target, Say.TELEPORT, describe(error));
      case Result.Ok<TpaRequest, TpaError>(var request) -> {
        if (accept) {
          accept(target, request, chosen);
        } else {
          var _ = desk.take(target.getUniqueId(), chosen);
          Say.info(target, Say.TELEPORT, EssentialsCopy.tpaDeniedTarget());
          online(request.requester())
              .ifPresent(p ->
                  Say.error(p, Say.TELEPORT, EssentialsCopy.tpaDeniedRequester(target.getName())));
        }
      }
    }
  }

  private void accept(Player target, TpaRequest request, TpaSelector chosen) {
    var requester = online(request.requester());
    var mover = online(request.mover());
    var destination = online(request.destination());
    if (requester.isEmpty() || mover.isEmpty() || destination.isEmpty()) {
      Say.error(target, Say.TELEPORT, EssentialsCopy.tpaPlayerNoLongerOnline());
      return;
    }
    if (flow.isBusy(request.requester()) || flow.isBusy(request.target())) {
      Say.error(target, Say.TELEPORT, EssentialsCopy.tpaBusy());
      return;
    }
    var _ = desk.take(target.getUniqueId(), chosen);
    Say.success(
        requester.orElseThrow(),
        Say.TELEPORT,
        EssentialsCopy.tpaAcceptedRequester(target.getName()));
    flow.start(
        new Ticket(
            mover.orElseThrow(),
            requester.orElseThrow(),
            TeleportKind.TPA,
            Destination.player(destination.orElseThrow()),
            Optional.of(target)));
  }

  private Optional<Player> online(UUID player) {
    return Optional.ofNullable(runtime.server().getPlayer(player));
  }

  private static Component button(String label, String command, NamedTextColor color) {
    return Component.text(label, color).clickEvent(ClickEvent.runCommand(command));
  }

  private static String describe(TpaError error) {
    return switch (error) {
      case TpaError.SelfRequest() -> EssentialsCopy.tpaErrorSelf();
      case TpaError.NotAccepting() -> EssentialsCopy.tpaErrorNotAccepting();
      case TpaError.TooSoon(var remaining) ->
          EssentialsCopy.tpaErrorTooSoon(DurationText.format(remaining));
      case TpaError.Conflicting(var pending) ->
          switch (pending) {
            case TO_TARGET -> EssentialsCopy.tpaErrorConflictingToTarget();
            case TO_REQUESTER -> EssentialsCopy.tpaErrorConflictingToRequester();
          };
      case TpaError.NoPendingRequest() -> EssentialsCopy.tpaErrorNoPending();
      case TpaError.NoRequestFrom(var _) -> EssentialsCopy.tpaErrorNoRequestFrom();
      case TpaError.NoSuchRequest(var _) -> EssentialsCopy.tpaErrorNoSuchRequest();
    };
  }
}
