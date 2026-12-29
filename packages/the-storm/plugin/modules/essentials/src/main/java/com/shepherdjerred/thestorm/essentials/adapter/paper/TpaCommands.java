package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.mojang.brigadier.arguments.LongArgumentType.longArg;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;

import com.mojang.brigadier.arguments.LongArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Friends;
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
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/**
 * {@code /tpa}, {@code /tpahere}, {@code /tpaccept}, {@code /tpdeny}, {@code /tpacancel} and {@code
 * /tptoggle}. A target who ignores the requester never receives the request. The player who asks
 * pays when the request is accepted. The clickable buttons name the exact request (requester and
 * id), so a requester cannot swap a {@code /tpa} for a {@code /tpahere} under the target's click.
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
  private final StaffCommands staff;
  private final com.shepherdjerred.thestorm.essentials.app.TpaToggles toggles;

  record Rollout(
      Duration timeout, com.shepherdjerred.thestorm.core.expansion.ManagedGameplay flags) {}

  /** Rollout, player lookup, staff cancellation, and saved request preferences. */
  record Scope(
      Rollout rollout,
      Services services,
      StaffCommands staff,
      com.shepherdjerred.thestorm.essentials.app.TpaToggles toggles) {}

  TpaCommands(PaperRuntime runtime, TeleportFlow flow, TpaDesk desk, Scope scope) {
    this.runtime = runtime;
    this.flow = flow;
    this.desk = desk;
    this.timeout = scope.rollout().timeout();
    this.flags = scope.rollout().flags();
    this.services = scope.services();
    this.staff = scope.staff();
    this.toggles = scope.toggles();
  }

  private Optional<Player> named(String token) {
    return PlayerHandles.online(runtime.server(), services.find(Nicknames.class), token);
  }

  void register(CommandRegistrar commands) {
    commands.register(request("tpa", TpaRequest.Direction.TO_TARGET).build());
    commands.register(request("tpahere", TpaRequest.Direction.TO_REQUESTER).build());
    commands.register(answer("tpaccept", true).build());
    commands.register(answer("tpdeny", false).build());
    commands.register(
        literal("tpacancel")
            .requires(Cmd.permission(EssentialsPermissions.TPA))
            .executes(context -> Cmd.asPlayer(context, this::withdraw))
            .then(staff.arguments("tpacancel"))
            .build());
    commands.register(
        literal("tptoggle")
            .requires(Cmd.permission(EssentialsPermissions.TPA))
            .executes(context -> Cmd.asPlayer(context, this::toggle))
            .build());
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
                .suggests(Cmd.onlinePlayers())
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
                .suggests(Cmd.onlinePlayers())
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
    var _ =
        toggles
            .toggle(player.getUniqueId())
            .whenCompleteAsync(
                (accepting, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    Say.error(
                        player, Say.TELEPORT, EssentialsCopy.settingsTeleportRequestsFailed());
                  } else if (accepting) {
                    Say.success(player, Say.TELEPORT, EssentialsCopy.settingsTeleportRequestsOn());
                  } else {
                    Say.info(player, Say.TELEPORT, EssentialsCopy.settingsTeleportRequestsOff());
                  }
                },
                runtime.scheduler().mainThread());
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
        if (!acceptedForFriend(requester, target, request)) {
          offerToTarget(requester, target, request);
        }
      }
      case Result.Err<TpaRequest, TpaError>(var error) ->
          Say.error(requester, Say.TELEPORT, describe(error));
    }
  }

  /** {@code /tpacancel}: withdraws every request {@code requester} sent and tells each target. */
  private void withdraw(Player requester) {
    switch (desk.withdraw(requester.getUniqueId())) {
      case Result.Err<List<TpaRequest>, TpaError>(var error) ->
          Say.error(requester, Say.TELEPORT, describe(error));
      case Result.Ok<List<TpaRequest>, TpaError>(var withdrawn) -> {
        var targets =
            withdrawn.stream()
                .map(request -> online(request.target()))
                .flatMap(Optional::stream)
                .toList();
        Say.success(requester, Say.TELEPORT, withdrawnText(withdrawn.size(), targets));
        targets.forEach(target ->
            Say.info(target, Say.TELEPORT, EssentialsCopy.tpaWithdrawnNotify(requester.getName())));
      }
    }
  }

  private static String withdrawnText(int count, List<Player> targets) {
    var requests =
        count == 1 ? EssentialsCopy.tpaRequestWordSingle() : EssentialsCopy.tpaRequestWordMany();
    if (targets.isEmpty()) {
      return EssentialsCopy.tpaWithdrewNoneTargets(requests);
    }
    return EssentialsCopy.tpaWithdrewToTargets(
        requests, String.join(", ", targets.stream().map(Player::getName).toList()));
  }

  /**
   * Accepts a {@code /tpa} for the target when they are friends and the target turned on friend
   * auto-accept. Never for {@code /tpahere}, which would move the target without their say. A busy
   * target is not auto-accepted, so the usual buttons let them answer once they are free. Both
   * checks are in memory, so the request is answered on the spot.
   */
  private boolean acceptedForFriend(Player requester, Player target, TpaRequest request) {
    if (request.direction() != TpaRequest.Direction.TO_TARGET
        || flow.isBusy(request.requester())
        || flow.isBusy(request.target())) {
      return false;
    }
    var friends = services.find(Friends.class);
    if (friends.isEmpty()
        || !friends
            .orElseThrow()
            .autoAcceptsTeleportFrom(target.getUniqueId(), requester.getUniqueId())) {
      return false;
    }
    Say.info(target, Say.TELEPORT, EssentialsCopy.tpaFriendAutoAccept(requester.getName()));
    answer(
        target,
        Optional.of(new TpaSelector.Exact(requester.getUniqueId(), request.id())),
        true,
        false);
    return true;
  }

  /** Tells the target, or lets a staff member's {@code tpauto} accept for them. */
  private void offerToTarget(Player requester, Player target, TpaRequest request) {
    if (!desk.automatic(target.getUniqueId())
        || !target.hasPermission("thestorm.essentials.tpauto")) {
      notifyTarget(target, requester, request);
      return;
    }
    runtime.onMain(
        flags.enabled(
            com.shepherdjerred.thestorm.core.expansion.ManagedGameplay.STAFF, target.getUniqueId()),
        "automatic request acceptance",
        enabled -> {
          if (enabled
              && target.isOnline()
              && target.hasPermission("thestorm.essentials.tpauto")
              && desk.automatic(target.getUniqueId()))
            answer(
                target,
                Optional.of(new TpaSelector.Exact(requester.getUniqueId(), request.id())),
                true,
                false);
          else notifyTarget(target, requester, request);
        },
        _ -> notifyTarget(target, requester, request));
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
    answer(
        target,
        selector,
        accept,
        !com.shepherdjerred.thestorm.core.players.DelegatedCommand.active());
  }

  private void answer(
      Player target, Optional<TpaSelector> selector, boolean accept, boolean manual) {
    var chosen = selector.orElseGet(TpaSelector.Newest::new);
    switch (desk.peek(target.getUniqueId(), chosen)) {
      case Result.Err<TpaRequest, TpaError>(var error) ->
          Say.error(target, Say.TELEPORT, describe(error));
      case Result.Ok<TpaRequest, TpaError>(var request) -> {
        if (accept) {
          accept(target, request, chosen, manual);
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

  private void accept(Player target, TpaRequest request, TpaSelector chosen, boolean manual) {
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
    var ticket =
        Ticket.accepted(
            mover.orElseThrow(),
            requester.orElseThrow(),
            Destination.player(destination.orElseThrow()),
            target);
    if (manual) {
      ticket =
          ticket.onArrival(() ->
              services
                  .find(com.shepherdjerred.thestorm.core.players.FriendDiscovery.class)
                  .ifPresent(tips -> tips.teleportAccepted(request.target(), request.requester())));
    }
    flow.start(ticket);
  }

  private Optional<Player> online(UUID player) {
    return Optional.ofNullable(runtime.server().getPlayer(player));
  }

  private static Component button(String label, String command, NamedTextColor color) {
    return Component.text(label, color).clickEvent(ClickEvent.runCommand(command));
  }

  private static String describe(TpaError error) {
    return switch (error) {
      case TpaError.Undeliverable() -> EssentialsCopy.tpaErrorUndeliverable();
      case TpaError.NoOutgoingRequest() -> EssentialsCopy.tpaErrorNoOutgoing();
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
