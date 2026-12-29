package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.IntegerArgumentType.getInteger;
import static com.mojang.brigadier.arguments.IntegerArgumentType.integer;
import static com.shepherdjerred.thestorm.towns.adapter.paper.TownCommands.asPlayer;
import static com.shepherdjerred.thestorm.towns.adapter.paper.TownCommands.chunkOf;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.entity.Player;

/** A review remains bound to its actor and original location. No command relocates a preview. */
final class ExpansionCommands {
  private static final String RADIUS = "radius";
  private final TownService towns;
  private final TownCommands.Parts parts;
  private final GovernanceCommands governance;
  private final LandAccessCommands access;
  private final Map<UUID, Review> reviews = new HashMap<>();
  private final Map<UUID, Object> quoting = new HashMap<>();

  ExpansionCommands(TownService towns, TownCommands.Parts parts) {
    this.towns = towns;
    this.parts = parts;
    this.governance = new GovernanceCommands(towns, parts);
    this.access = new LandAccessCommands(towns, parts);
  }

  private record Review(ClaimPlan plan, Instant expires) {}

  void attachTown(LiteralArgumentBuilder<CommandSourceStack> town) {
    governance.attachTown(town);
    access.attachTown(town);
    for (var alias : List.of("outpost", "outposts")) {
      town.then(Commands.literal(alias).executes(context -> asPlayer(context, this::outpost)));
    }
  }

  GovernanceCommands governance() {
    return governance;
  }

  LandAccessCommands access() {
    return access;
  }

  private void outpost(Player player) {
    outpost(player, LandPrompt.CHAT);
  }

  void outpost(Player player, LandPrompt prompt) {
    var id = player.getUniqueId();
    cancel(id);
    switch (towns.land().outpost(id, chunkOf(player))) {
      case Result.Err<ClaimPlan, List<ClaimProblem>>(var problems) -> refuse(player, problems);
      case Result.Ok<ClaimPlan, List<ClaimProblem>>(var plan) -> {
        var token = new Object();
        quoting.put(id, token);
        var _ =
            parts
                .treasury()
                .balance(id)
                .whenCompleteAsync(
                    (amount, failure) -> {
                      if (!quoting.remove(id, token) || !player.isOnline()) return;
                      if (failure != null) {
                        parts.runtime().logger().error("Outpost quotation failed", failure);
                        player.sendMessage(Notices.error(TownsCopy.commonSaveFailed()));
                        return;
                      }
                      quote(
                          player,
                          plan,
                          amount.fold(money -> money.amount(), problem -> -1L),
                          prompt);
                    },
                    parts.runtime().scheduler().mainThread());
      }
    }
  }

  private void quote(Player player, ClaimPlan plan, long balance, LandPrompt prompt) {
    if (!chunkOf(player).equals(plan.center())
        || !towns.land().outpost(player.getUniqueId(), plan.center()).equals(Result.ok(plan))) {
      player.sendMessage(Notices.error(TownsCopy.expansionExpired()));
      return;
    }
    var slot = plan.outpost().orElseThrow();
    if (balance < slot.price()) {
      player.sendMessage(Notices.error(TownsCopy.expansionOutpostPoor(slot.price())));
      return;
    }
    var details =
        TownsCopy.expansionOutpostPreview(
            slot.number(), plan.center().world(), slot.price(), balance - slot.price());
    player.sendMessage(Notices.info(details));
    show(player, plan, prompt, details);
  }

  private void cancel(UUID player) {
    quoting.remove(player);
    reviews.remove(player);
  }

  void attach(LiteralArgumentBuilder<CommandSourceStack> claim) {
    governance.attachClaim(claim);
    access.attachClaim(claim);
    claim.then(
        Commands.literal("auto")
            .executes(context -> asPlayer(context, this::showAutoClaim))
            .then(
                Commands.literal("on")
                    .executes(context -> asPlayer(context, player -> setAutoClaim(player, true))))
            .then(
                Commands.literal("off")
                    .executes(
                        context -> asPlayer(context, player -> setAutoClaim(player, false)))));
    claim.then(
        Commands.argument(RADIUS, integer(0, towns.land().policy().maxRadius()))
            .executes(context ->
                asPlayer(context, player -> preview(player, getInteger(context, RADIUS)))));
    claim.then(Commands.literal("confirm").executes(context -> asPlayer(context, this::confirm)));
    claim.then(
        Commands.literal("cancel")
            .executes(context ->
                asPlayer(
                    context,
                    player -> {
                      cancel(player.getUniqueId());
                      player.sendMessage(Notices.info(TownsCopy.expansionCancelled()));
                    })));
  }

  boolean needsReview(Player player) {
    cancel(player.getUniqueId());
    var chunk = chunkOf(player);
    return towns.land().policy().nether().equals(chunk.world())
        || towns
            .land()
            .neighbor(player.getUniqueId(), chunk)
            .filter(other -> !other.blocked())
            .isPresent();
  }

  private Instant now() {
    return towns.settling().clocks().time().instant();
  }

  void preview(Player player, int radius) {
    preview(player, radius, LandPrompt.CHAT);
  }

  void preview(Player player, int radius, LandPrompt prompt) {
    var id = player.getUniqueId();
    cancel(id);
    switch (towns.land().preview(id, chunkOf(player), radius)) {
      case Result.Err<ClaimPlan, List<ClaimProblem>>(var problems) -> refuse(player, problems);
      case Result.Ok<ClaimPlan, List<ClaimProblem>>(var plan) -> show(player, plan, prompt, "");
    }
  }

  private boolean clear(Player player, ClaimPlan plan) {
    if (!towns.land().policy().nether().equals(plan.center().world())) return true;
    var result = PortalClearance.inspect(player.getWorld(), plan);
    if (result == PortalClearance.Status.CLEAR) return true;
    player.sendMessage(
        Notices.error(
            result == PortalClearance.Status.UNLOADED
                ? TownsCopy.expansionUnloaded()
                : TownsCopy.expansionPortalScan()));
    return false;
  }

  private void show(Player player, ClaimPlan plan, LandPrompt prompt, String quote) {
    if (!clear(player, plan)) return;
    var center = plan.center();
    var now = now();
    reviews.values().removeIf(review -> !now.isBefore(review.expires()));
    reviews.put(player.getUniqueId(), new Review(plan, now.plusSeconds(30)));
    var warning =
        plan.nearest()
            .map(near ->
                TownsCopy.expansionWarning(townName(near.town()), near.distance(), near.minimum()));
    warning.ifPresent(text -> player.sendMessage(Notices.info(text)));
    var text =
        TownsCopy.expansionPreview(
            plan.additions().size(),
            center.world(),
            center.x(),
            center.z(),
            plan.allowance() - plan.owned() - plan.additions().size());
    player.sendMessage(Notices.info(text));
    prompt.review(
        player, String.join(" ", quote, warning.orElse(""), text).strip(), reviews, this::confirm);
    parts.borders().show(player, Duration.ofSeconds(30));
  }

  private void confirm(Player player) {
    var review = reviews.remove(player.getUniqueId());
    if (review == null
        || !now().isBefore(review.expires())
        || !review.plan().center().equals(chunkOf(player))) {
      player.sendMessage(Notices.error(TownsCopy.expansionExpired()));
      return;
    }
    if (!clear(player, review.plan())) return;
    if (review.plan().outpost().isPresent()) {
      purchase(player, review.plan());
      return;
    }
    switch (towns.land().apply(player.getUniqueId(), review.plan())) {
      case Result.Err<Change<ClaimPlan>, List<ClaimProblem>>(var problems) ->
          refuse(player, problems);
      case Result.Ok<Change<ClaimPlan>, List<ClaimProblem>>(var change) -> {
        var plan = change.value();
        parts
            .runtime()
            .whenSaved(
                player,
                change.saved(),
                Notices.success(
                    plan.additions().size() == 1
                        ? TownsCopy.claimClaimed(
                            plan.additions().getFirst().chunk().x(),
                            plan.additions().getFirst().chunk().z(),
                            townName(plan.town()))
                        : TownsCopy.expansionClaimed(
                            plan.additions().size(), townName(plan.town()))));
        parts.runtime().measured(player, change.saved(), ProductAnalytics.Action.LAND_CLAIMED);
      }
    }
  }

  private void purchase(Player player, ClaimPlan plan) {
    switch (towns.land().purchase(player.getUniqueId(), plan, parts.outposts())) {
      case Result.Err<CompletableFuture<Boolean>, List<ClaimProblem>>(var problems) ->
          refuse(player, problems);
      case Result.Ok<CompletableFuture<Boolean>, List<ClaimProblem>>(var saved) -> {
        int price = plan.outpost().orElseThrow().price();
        var _ =
            saved.whenCompleteAsync(
                (bought, failure) -> {
                  if (failure != null) {
                    parts.runtime().logger().error("Saving an outpost failed", failure);
                    player.sendMessage(Notices.error(TownsCopy.commonSaveFailed()));
                  } else if (!bought) {
                    player.sendMessage(Notices.error(TownsCopy.expansionOutpostPoor(price)));
                  } else {
                    player.sendMessage(
                        Notices.success(
                            TownsCopy.expansionOutpostSaved(plan.center().world(), price)));
                    parts
                        .runtime()
                        .analytics()
                        .interaction(player.getUniqueId(), ProductAnalytics.Action.LAND_CLAIMED);
                  }
                },
                parts.runtime().scheduler().mainThread());
      }
    }
  }

  private void showAutoClaim(Player player) {
    var holding = towns.settling().state().townOf(player.getUniqueId());
    if (holding.isEmpty()) {
      player.sendMessage(
          Notices.info(Explanations.explain(new ClaimProblem.NotInTown(), this::townName)));
      return;
    }
    var town = holding.get();
    player.sendMessage(
        Notices.info(
            town.autoClaim()
                ? TownsCopy.claimAutoStatusOn(town.name(), parts.autoClaim().blocks())
                : TownsCopy.claimAutoStatusOff(town.name())));
  }

  private void setAutoClaim(Player player, boolean on) {
    switch (towns.setAutoClaim(player.getUniqueId(), on)) {
      case Result.Ok<Change<Town>, List<ClaimProblem>>(var change) ->
          parts
              .runtime()
              .whenSaved(
                  player,
                  change.saved(),
                  Notices.success(
                      TownsCopy.claimAutoToggled(
                          on ? TownsCopy.commonStateOn() : TownsCopy.commonStateOff(),
                          change.value().name())));
      case Result.Err<Change<Town>, List<ClaimProblem>>(var problems) ->
          problems.forEach(problem ->
              player.sendMessage(Notices.error(Explanations.explain(problem, this::townName))));
    }
  }

  private String townName(UUID id) {
    return towns.settling().state().town(id).orElseThrow().name();
  }

  private void refuse(Player player, List<ClaimProblem> problems) {
    problems.forEach(problem ->
        player.sendMessage(Notices.error(Explanations.explain(problem, this::townName))));
  }
}
