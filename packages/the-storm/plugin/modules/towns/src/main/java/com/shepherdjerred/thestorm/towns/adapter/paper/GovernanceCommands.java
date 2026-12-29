package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.shepherdjerred.thestorm.towns.adapter.paper.TownCommands.asPlayer;
import static com.shepherdjerred.thestorm.towns.adapter.paper.TownCommands.chunkOf;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.Governance;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.LandZone;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter.Preset;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter.Rule;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.bukkit.entity.Player;

/** Lists the same answers that will be saved. Only the affected answers appear in a preview. */
final class GovernanceCommands {
  private final Governance governance;
  private final TownsState state;
  private final TownCommands.Parts parts;
  private final InstantSource clock;
  private final Map<UUID, Review> pending = new HashMap<>();

  private record Review(LandEdit edit, Instant expires) {}

  GovernanceCommands(TownService towns, TownCommands.Parts parts) {
    this.governance = new Governance(towns.settling());
    this.state = towns.settling().state();
    this.parts = parts;
    this.clock = towns.settling().clocks().time();
  }

  void attachTown(LiteralArgumentBuilder<CommandSourceStack> town) {
    var presets = Commands.literal("preset").executes(ctx -> asPlayer(ctx, this::current));
    for (var preset : Preset.values()) {
      presets.then(
          Commands.literal(preset.name().toLowerCase(Locale.ROOT))
              .executes(ctx ->
                  asPlayer(
                      ctx,
                      p -> preview(p, governance.settings(p.getUniqueId(), preset.charter())))));
    }
    var rules = Commands.literal("rule").executes(ctx -> asPlayer(ctx, this::current));
    for (var rule : Rule.values()) {
      rules.then(
          Commands.literal(rule.name().toLowerCase(Locale.ROOT))
              .then(
                  Commands.literal("on")
                      .executes(ctx -> asPlayer(ctx, p -> editRule(p, rule, true))))
              .then(
                  Commands.literal("off")
                      .executes(ctx -> asPlayer(ctx, p -> editRule(p, rule, false)))));
    }
    rules.then(Commands.literal("confirm").executes(ctx -> asPlayer(ctx, this::confirm)));
    rules.then(
        Commands.literal("cancel")
            .executes(ctx ->
                asPlayer(
                    ctx,
                    p -> {
                      pending.remove(p.getUniqueId());
                      p.sendMessage(Notices.info(TownsCopy.governanceCancelled()));
                    })));
    town.then(presets).then(rules);
  }

  void attachClaim(LiteralArgumentBuilder<CommandSourceStack> claim) {
    for (var zone : LandZone.values()) {
      String command = zone == LandZone.RESERVED ? "reserve" : zone.name().toLowerCase(Locale.ROOT);
      claim.then(
          Commands.literal(command)
              .executes(ctx ->
                  asPlayer(
                      ctx, p -> preview(p, governance.zone(p.getUniqueId(), chunkOf(p), zone)))));
    }
  }

  private void current(Player player) {
    var town = state.townOf(player.getUniqueId());
    if (town.isEmpty() || town.orElseThrow().isCamp()) {
      problem(player, Governance.Problem.MAYOR);
      return;
    }
    var charter = state.charter(town.orElseThrow().id());
    var name =
        charter
            .preset()
            .map(preset ->
                switch (preset) {
                  case STANDARD -> TownsCopy.governanceStandard();
                  case TOGETHER -> TownsCopy.governanceTogether();
                  case PLANNED -> TownsCopy.governancePlanned();
                })
            .orElseGet(TownsCopy::governanceCustom);
    player.sendMessage(Notices.info(TownsCopy.governanceCurrent(town.orElseThrow().name(), name)));
    for (var rule : Rule.values()) player.sendMessage(Notices.info(answer(charter, rule)));
  }

  private void editRule(Player player, Rule rule, boolean enabled) {
    var id = player.getUniqueId();
    var town = state.townIdOf(id);
    if (town.isEmpty()) {
      problem(player, Governance.Problem.MAYOR);
      return;
    }
    preview(player, governance.settings(id, state.charter(town.orElseThrow()).with(rule, enabled)));
  }

  void zone(Player player, LandZone zone, LandPrompt prompt) {
    preview(player, governance.zone(player.getUniqueId(), chunkOf(player), zone), prompt);
  }

  void settings(Player player, TownCharter answers, LandPrompt prompt) {
    preview(player, governance.settings(player.getUniqueId(), answers), prompt);
  }

  private void preview(Player player, Result<LandEdit, Governance.Problem> result) {
    preview(player, result, LandPrompt.CHAT);
  }

  private void preview(
      Player player, Result<LandEdit, Governance.Problem> result, LandPrompt prompt) {
    var id = player.getUniqueId();
    pending.remove(id);
    switch (result) {
      case Result.Err<LandEdit, Governance.Problem>(var error) -> problem(player, error);
      case Result.Ok<LandEdit, Governance.Problem>(var edit) -> {
        pending.put(id, new Review(edit, clock.instant().plusSeconds(30)));
        var changes = new java.util.ArrayList<String>();
        switch (edit) {
          case LandEdit.Diplomacy ignored -> throw new IllegalStateException("Use /nation");
          case LandEdit.Zone z ->
              changes.add(
                  switch (z.after()) {
                    case RESERVED -> TownsCopy.governanceReserve();
                    case OPEN -> TownsCopy.governanceOpen();
                    case LOT -> TownsCopy.governanceLot();
                  });
          case LandEdit.Settings settings -> {
            for (var rule : Rule.values()) {
              if (settings.before().enabled().contains(rule)
                  != settings.after().enabled().contains(rule))
                changes.add(answer(settings.after(), rule));
            }
          }
        }
        changes.forEach(change -> player.sendMessage(Notices.info(change)));
        prompt.review(player, String.join(" ", changes), pending, this::confirm);
        player.sendMessage(
            Notices.info(TownsCopy.governanceReview(state.town(edit.town()).orElseThrow().name())));
      }
    }
  }

  private void confirm(Player player) {
    var review = pending.remove(player.getUniqueId());
    if (review == null
        || !clock.instant().isBefore(review.expires())
        || (review.edit() instanceof LandEdit.Zone z && !chunkOf(player).equals(z.chunk()))) {
      problem(player, Governance.Problem.STALE);
      return;
    }
    switch (governance.confirm(player.getUniqueId(), review.edit())) {
      case Result.Err<Change<LandEdit>, Governance.Problem>(var error) -> problem(player, error);
      case Result.Ok<Change<LandEdit>, Governance.Problem>(var change) ->
          parts
              .runtime()
              .whenSaved(
                  player,
                  change.saved(),
                  Notices.success(
                      TownsCopy.governanceSaved(
                          state.town(change.value().town()).orElseThrow().name())));
    }
  }

  static String answer(TownCharter charter, Rule rule) {
    return switch (rule) {
      case EXPANSION ->
          answer(
              charter.membersClaim(),
              TownsCopy.governanceExpansionAll(),
              TownsCopy.governanceExpansionLeaders());
      case LOTS ->
          answer(
              charter.markedLotsOnly(),
              TownsCopy.governanceLotsOnly(),
              TownsCopy.governanceLotsOpen());
      case OUTSIDERS ->
          answer(
              charter.outsideHomes(),
              TownsCopy.governanceOutsidersYes(),
              TownsCopy.governanceOutsidersNo());
      case VISITORS ->
          answer(
              charter.memberGuests(),
              TownsCopy.governanceVisitorsAll(),
              TownsCopy.governanceVisitorsLeaders());
      case FRIENDS ->
          answer(
              charter.friendGuests(),
              TownsCopy.governanceFriendsYes(),
              TownsCopy.governanceFriendsNo());
      case DOORS ->
          answer(
              charter.sharedDoors(),
              TownsCopy.governanceDoorsAll(),
              TownsCopy.governanceDoorsOwner());
      case STORAGE ->
          answer(
              charter.sharedStorage(),
              TownsCopy.governanceStorageAll(),
              TownsCopy.governanceStorageOwner());
    };
  }

  private static String answer(boolean enabled, String on, String off) {
    return enabled ? on : off;
  }

  private static void problem(Player player, Governance.Problem error) {
    player.sendMessage(
        Notices.error(
            switch (error) {
              case MAYOR -> TownsCopy.governanceMayor();
              case LEADER -> TownsCopy.governanceLeader();
              case SHARED_ONLY -> TownsCopy.governanceShared();
              case UNCHANGED -> TownsCopy.governanceUnchanged();
              case STALE -> TownsCopy.expansionExpired();
              case BUSY -> TownsCopy.commonBusy();
            }));
  }
}
