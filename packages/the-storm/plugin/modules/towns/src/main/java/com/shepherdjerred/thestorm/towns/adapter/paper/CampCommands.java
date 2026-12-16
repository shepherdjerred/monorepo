package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.MembershipService;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimAllowance;
import com.shepherdjerred.thestorm.towns.domain.town.CampClock;
import com.shepherdjerred.thestorm.towns.domain.town.CampPolicy;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import com.shepherdjerred.thestorm.tracks.app.Track;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.bukkit.entity.Player;

/** {@code /camp}: the first home, before a public town. */
final class CampCommands {

  static final String DELETED =
      "The camp was deleted. Its land is wilderness again. Locked containers stay locked.";

  private final TownService towns;
  private final TownsState state;
  private final MembershipService members;
  private final Names names;
  private final TownCommands.Services runtime;
  private final GovernorLevels levels;
  private final CampPolicy policy;
  private final ClaimAllowance allowance;
  private final InstantSource time;
  private final CampLife life;

  record Parts(
      TownService towns,
      TownsState state,
      MembershipService members,
      Names names,
      TownCommands.Services runtime,
      GovernorLevels levels,
      CampPolicy policy,
      ClaimAllowance allowance,
      InstantSource time,
      CampLife life) {}

  CampCommands(Parts parts) {
    this.towns = parts.towns();
    this.state = parts.state();
    this.members = parts.members();
    this.names = parts.names();
    this.runtime = parts.runtime();
    this.levels = parts.levels();
    this.policy = parts.policy();
    this.allowance = parts.allowance();
    this.time = parts.time();
    this.life = parts.life();
  }

  void register(CommandRegistrar commands) {
    commands.register(camp());
  }

  private LiteralCommandNode<CommandSourceStack> camp() {
    return Commands.literal("camp")
        .executes(context -> TownCommands.asPlayer(context, this::status))
        .then(
            Commands.literal("create")
                .executes(context -> TownCommands.asPlayer(context, this::create)))
        .then(invite())
        .then(join())
        .then(
            Commands.literal("leave")
                .executes(context -> TownCommands.asPlayer(context, this::leave)))
        .then(kick())
        .then(
            Commands.literal("delete")
                .executes(context -> TownCommands.asPlayer(context, player -> delete(player, "")))
                .then(
                    Commands.argument("confirm", word())
                        .suggests((context, builder) -> {
                          if ("delete".startsWith(builder.getRemainingLowerCase())) {
                            builder.suggest("delete");
                          }
                          return builder.buildFuture();
                        })
                        .executes(context ->
                            TownCommands.asPlayer(
                                context, player -> delete(player, getString(context, "confirm"))))))
        .then(
            Commands.literal("charter")
                .then(
                    Commands.argument("name", word())
                        .executes(context ->
                            TownCommands.asPlayer(
                                context, player -> charter(player, getString(context, "name"))))))
        .build();
  }

  private com.mojang.brigadier.builder.LiteralArgumentBuilder<CommandSourceStack> invite() {
    return Commands.literal("invite")
        .then(
            Commands.argument(TownCommands.PLAYER, word())
                .suggests(TownCommands::suggestOnline)
                .executes(context ->
                    TownCommands.asPlayer(
                        context,
                        player ->
                            names.resolve(
                                player,
                                getString(context, TownCommands.PLAYER),
                                target -> invite(player, target)))));
  }

  private com.mojang.brigadier.builder.LiteralArgumentBuilder<CommandSourceStack> kick() {
    return Commands.literal("kick")
        .then(
            Commands.argument(TownCommands.PLAYER, word())
                .suggests(TownCommands::suggestOnline)
                .executes(context ->
                    TownCommands.asPlayer(
                        context,
                        player ->
                            names.resolve(
                                player,
                                getString(context, TownCommands.PLAYER),
                                target -> kick(player, target)))));
  }

  private com.mojang.brigadier.builder.LiteralArgumentBuilder<CommandSourceStack> join() {
    return Commands.literal("join")
        .then(
            Commands.argument("owner", word())
                .suggests(TownCommands::suggestOnline)
                .executes(context ->
                    TownCommands.asPlayer(
                        context, player -> join(player, getString(context, "owner")))));
  }

  private void status(Player player) {
    var holding = state.townOf(player.getUniqueId());
    if (holding.isEmpty()) {
      player.sendMessage(
          Notices.info(
              "You have no camp. Place a bed, or a chest and a door, and one is created for you."
                  + " Or run /camp create. /camp help explains the rest."));
      return;
    }
    var town = holding.get();
    if (!town.isCamp()) {
      player.sendMessage(
          Notices.info("You are in the town " + town.name() + ". Camps are the first home."));
      return;
    }
    var claims = state.claimCount(town.id());
    var days = Duration.between(time.instant(), CampClock.lapsesAt(town, policy)).toDays();
    player.sendMessage(
        Notices.info(
            "Your camp has "
                + town.members().size()
                + "/"
                + policy.members()
                + " members and "
                + claims
                + "/"
                + policy.chunks()
                + " chunks. Active on "
                + CampText.days(town.activeDays())
                + ", so it is kept for "
                + CampText.kept(town, policy)
                + " after the last visit; about "
                + CampText.days(Math.max(0, days))
                + " remain."
                + CampText.next(town, policy)
                + " Auto-claim is "
                + (town.autoClaim() ? "on" : "off")
                + ". /camp help explains it."
                + upgradeHint(player, town, claims)));
  }

  private String upgradeHint(Player player, Town camp, int claims) {
    if (!camp.owner().equals(player.getUniqueId())) {
      return "";
    }
    var governorLevel = levels.of(player);
    if (governorLevel >= 1) {
      return " Ready to upgrade: run /camp charter <name> to turn your camp into a town (raises"
          + " your limit to "
          + allowance.forLevel(governorLevel)
          + " chunks and stops the inactivity clock).";
    }
    if (claims >= policy.chunks()) {
      return " To claim more than "
          + policy.chunks()
          + " chunks: (1) train Governor I in /perks, then (2) run /camp charter <name>.";
    }
    return "";
  }

  private void create(Player player) {
    runtime.report(
        player,
        towns.foundCamp(player.getUniqueId(), player.getName()),
        town ->
            Notices.success(
                "Created your camp. Stand where you want to build and run /claim. /camp help"
                    + " explains claims, personal chunks, and invites."));
  }

  private void invite(Player player, PlayerRef target) {
    var result = members.invite(player.getUniqueId(), target);
    if (result instanceof Result.Ok) {
      player.sendMessage(Notices.success("Invited " + target.name() + " to your camp."));
      var online = names.server().getPlayer(target.id());
      if (online != null) {
        online.sendMessage(
            Notices.info(
                player.getName()
                    + " invited you to their camp. Join with /camp join "
                    + player.getName()
                    + "."));
      }
      return;
    }
    if (result instanceof Result.Err<Town, java.util.List<TownProblem>>(var problems)) {
      runtime.refuse(player, problems);
    }
  }

  private void join(Player player, String ownerName) {
    var camps = members.invitationsFor(player.getUniqueId()).stream().filter(Town::isCamp).toList();
    if (camps.isEmpty()) {
      player.sendMessage(Notices.error("You have no camp invitation."));
      return;
    }
    names.resolve(
        player,
        ownerName,
        owner -> {
          var match = camps.stream().filter(camp -> camp.owner().equals(owner.id())).findFirst();
          if (match.isEmpty()) {
            player.sendMessage(
                Notices.error(
                    "No camp invitation from " + ownerName + ". Join with /camp join <owner>."));
            return;
          }
          runtime.report(
              player,
              members.accept(player.getUniqueId(), match.get().name()),
              town -> Notices.success("Joined the camp. /claim takes a chunk for it."));
        });
  }

  private void leave(Player player) {
    runtime.report(
        player,
        members.leave(player.getUniqueId()),
        town ->
            Notices.success(
                "Left the camp. Your personal chunks are shared again, and your locks passed to"
                    + " the owner."));
  }

  private void kick(Player player, PlayerRef target) {
    runtime.report(
        player,
        members.kick(player.getUniqueId(), target),
        town -> Notices.success("Kicked " + target.name() + " from the camp."));
  }

  private void delete(Player player, String confirmation) {
    var result =
        towns.disbandCamp(player.getUniqueId(), confirmation, offlineNotices(player, confirmation));
    tellOthers(player, result);
    runtime.report(
        player,
        result,
        town ->
            Notices.success(
                "Deleted your camp and released its land. Locked containers stay locked."));
  }

  private Map<UUID, String> offlineNotices(Player player, String confirmation) {
    var holding = state.townOf(player.getUniqueId());
    if (holding.isEmpty() || !holding.get().isCamp() || !"delete".equalsIgnoreCase(confirmation)) {
      return Map.of();
    }
    var pending = new HashMap<UUID, String>();
    for (var member : holding.get().members().keySet()) {
      if (!member.equals(player.getUniqueId()) && names.server().getPlayer(member) == null) {
        pending.put(member, DELETED);
      }
    }
    return Map.copyOf(pending);
  }

  private void tellOthers(Player player, Result<Change<Town>, java.util.List<TownProblem>> result) {
    if (!(result instanceof Result.Ok<Change<Town>, java.util.List<TownProblem>>(var change))) {
      return;
    }
    var camp = change.value();
    var _ =
        change
            .saved()
            .whenCompleteAsync(
                (ok, failure) -> {
                  if (failure != null) {
                    return;
                  }
                  life.forget(player.getUniqueId());
                  for (var member : camp.members().keySet()) {
                    var online = names.server().getPlayer(member);
                    if (online != null && !online.equals(player)) {
                      online.sendMessage(Notices.info(DELETED));
                    }
                  }
                },
                runtime.scheduler().mainThread());
  }

  private void charter(Player player, String name) {
    if (!player.hasPermission(Track.GOVERNOR.permission(1))) {
      player.sendMessage(
          Notices.error(
              "Chartering a camp as a town takes Governor I. Train it with the Governor trainer or /perks."
                  + " Until then the camp stays."));
      return;
    }
    runtime.report(
        player,
        towns.charter(player.getUniqueId(), name, levels.of(player)),
        town ->
            Notices.success(
                town.name()
                    + " is a town now. The same land and members stay, and the idle clock has"
                    + " stopped."));
  }
}
