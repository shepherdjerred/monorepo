package com.shepherdjerred.thestorm.skills.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.skills.adapter.integrations.TownSkillRankings;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillMenus;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillSay;
import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.domain.AbilityRules;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.PerkKind;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillCategory;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import com.shepherdjerred.thestorm.skills.domain.SkillPerkCatalog;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import com.shepherdjerred.thestorm.skills.domain.SkillTier;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * {@code /skills} (alias {@code /mcmmo}) command tree supporting Chest GUIs, rich text views,
 * loadout configuration, leaderboards, town rankings, milestone gifts, and player preferences.
 */
final class SkillsCommands {

  private final SkillRuntime runtime;
  private final SkillMenus menus;

  SkillsCommands(SkillRuntime runtime, SkillMenus menus) {
    this.runtime = runtime;
    this.menus = menus;
  }

  void register(CommandRegistrar commands) {
    commands.register(
        Commands.literal("skills")
            .executes(ctx -> overview(ctx.getSource().getSender()))
            .then(Commands.literal("menu").executes(ctx -> openMenu(ctx.getSource().getSender())))
            .then(
                Commands.literal("text").executes(ctx -> textOverview(ctx.getSource().getSender())))
            .then(Commands.literal("gifts").executes(ctx -> gifts(ctx.getSource().getSender())))
            .then(
                Commands.literal("settings").executes(ctx -> settings(ctx.getSource().getSender())))
            .then(Commands.literal("town").executes(ctx -> town(ctx.getSource().getSender())))
            .then(
                Commands.literal("enable")
                    .executes(ctx -> setSkillsEnabled(ctx.getSource().getSender(), true)))
            .then(
                Commands.literal("disable")
                    .executes(ctx -> setSkillsEnabled(ctx.getSource().getSender(), false)))
            .then(buildTopBranch())
            .then(buildLoadoutBranch())
            .then(
                Commands.argument("skill", word())
                    .suggests((_, builder) -> suggestSkills(builder))
                    .executes(ctx -> detail(ctx.getSource().getSender(), getString(ctx, "skill"))))
            .build());
    commands.register(
        Commands.literal("mctop")
            .executes(ctx -> topOverall(ctx.getSource().getSender()))
            .then(Commands.literal("towns").executes(ctx -> topTowns(ctx.getSource().getSender())))
            .then(
                Commands.argument("skill", word())
                    .suggests((_, builder) -> suggestSkills(builder))
                    .executes(
                        ctx -> topSkill(ctx.getSource().getSender(), getString(ctx, "skill"))))
            .build());
  }

  private com.mojang.brigadier.builder.LiteralArgumentBuilder<
          io.papermc.paper.command.brigadier.CommandSourceStack>
      buildTopBranch() {
    return Commands.literal("top")
        .executes(ctx -> topOverall(ctx.getSource().getSender()))
        .then(Commands.literal("towns").executes(ctx -> topTowns(ctx.getSource().getSender())))
        .then(
            Commands.argument("skill", word())
                .suggests((_, builder) -> suggestSkills(builder))
                .executes(ctx -> topSkill(ctx.getSource().getSender(), getString(ctx, "skill"))));
  }

  private com.mojang.brigadier.builder.LiteralArgumentBuilder<
          io.papermc.paper.command.brigadier.CommandSourceStack>
      buildLoadoutBranch() {
    return Commands.literal("loadout")
        .then(
            Commands.argument("skill", word())
                .suggests((_, builder) -> suggestSkills(builder))
                .then(
                    Commands.argument("slot", word())
                        .suggests((_, builder) -> suggestSlots(builder))
                        .then(
                            Commands.argument("id", word())
                                .executes(ctx ->
                                    loadout(
                                        ctx.getSource().getSender(),
                                        getString(ctx, "skill"),
                                        getString(ctx, "slot"),
                                        getString(ctx, "id"))))));
  }

  int overview(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(SkillSay.info(SkillsCopy.commandPlayersOnly()));
      return Command.SINGLE_SUCCESS;
    }
    var view = runtime.preferences(player.getUniqueId()).defaultView();
    if (view == SkillPreferences.DefaultView.GUI) {
      player.sendMessage(SkillSay.compactOverviewLine(runtime.progress(player.getUniqueId()), 0));
      menus.openOverview(player);
      return Command.SINGLE_SUCCESS;
    }
    return textOverview(sender);
  }

  int openMenu(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(SkillSay.info(SkillsCopy.commandMenuPlayersOnly()));
      return Command.SINGLE_SUCCESS;
    }
    menus.openOverview(player);
    return Command.SINGLE_SUCCESS;
  }

  int textOverview(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(SkillSay.info(SkillsCopy.commandTextPlayersOnly()));
      return Command.SINGLE_SUCCESS;
    }
    var _ =
        runtime
            .levels()
            .progress(player.getUniqueId())
            .whenCompleteAsync(
                (progress, failure) -> {
                  if (failure != null) {
                    error(sender, failure);
                    return;
                  }
                  renderTextOverview(player, progress);
                },
                runtime.context().scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  int detail(CommandSender sender, String input) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(SkillSay.info(SkillsCopy.commandDetailPlayersOnly()));
      return Command.SINGLE_SUCCESS;
    }
    var skillOpt = parseSkill(input);
    if (skillOpt.isEmpty()) {
      sender.sendMessage(SkillSay.error(SkillsCopy.commandUnknownSkill(input)));
      return Command.SINGLE_SUCCESS;
    }
    var skill = skillOpt.orElseThrow();
    if (runtime.preferences(player.getUniqueId()).defaultView()
        == SkillPreferences.DefaultView.GUI) {
      menus.openDetail(player, skill);
      return Command.SINGLE_SUCCESS;
    }
    var _ =
        runtime
            .levels()
            .progress(player.getUniqueId())
            .whenCompleteAsync(
                (progress, failure) -> {
                  if (failure != null) {
                    error(sender, failure);
                    return;
                  }
                  showTextDetail(player, skill, progress);
                },
                runtime.context().scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  int loadout(CommandSender sender, String skillInput, String slotInput, String perkId) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(SkillSay.info(SkillsCopy.commandLoadoutPlayersOnly()));
      return Command.SINGLE_SUCCESS;
    }
    var skillOpt = parseSkill(skillInput);
    if (skillOpt.isEmpty()) {
      sender.sendMessage(SkillSay.error(SkillsCopy.commandUnknownSkill(skillInput)));
      return Command.SINGLE_SUCCESS;
    }
    var skill = skillOpt.orElseThrow();
    var updated = resolveLoadoutUpdate(new LoadoutRequest(player, skill, slotInput, perkId));
    if (updated.isEmpty()) {
      return Command.SINGLE_SUCCESS;
    }
    var _ =
        runtime
            .updateLoadout(player.getUniqueId(), skill, updated.orElseThrow())
            .whenCompleteAsync(
                (_, failure) -> {
                  if (failure != null) {
                    error(sender, failure);
                    return;
                  }
                  player.sendMessage(
                      SkillSay.success(
                          SkillsCopy.commandLoadoutUpdated(
                              skill.displayName(), slotInput, perkId)));
                },
                runtime.context().scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  int topOverall(CommandSender sender) {
    var _ =
        runtime
            .levels()
            .top(runtime.config().leaderboardSize())
            .whenCompleteAsync(
                (ranking, failure) -> {
                  if (failure != null) {
                    error(sender, failure);
                    return;
                  }
                  sender.sendMessage(SkillSay.info(SkillsCopy.commandLeaderboardHeader()));
                  for (int i = 0; i < ranking.size(); i++) {
                    var entry = ranking.get(i);
                    sender.sendMessage(
                        Component.text(
                            SkillsCopy.commandLeaderboardEntry(
                                i + 1, entry.name(), entry.powerLevel()),
                            NamedTextColor.GRAY));
                  }
                },
                runtime.context().scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  int topSkill(CommandSender sender, String skillInput) {
    var skillOpt = parseSkill(skillInput);
    if (skillOpt.isEmpty()) {
      sender.sendMessage(SkillSay.error(SkillsCopy.commandUnknownSkill(skillInput)));
      return Command.SINGLE_SUCCESS;
    }
    var skill = skillOpt.orElseThrow();
    var _ =
        runtime
            .levels()
            .topBySkill(skill, runtime.config().leaderboardSize())
            .whenCompleteAsync(
                (ranking, failure) -> {
                  if (failure != null) {
                    error(sender, failure);
                    return;
                  }
                  sender.sendMessage(
                      SkillSay.info(SkillsCopy.commandSkillLeaderboardHeader(skill.displayName())));
                  for (int i = 0; i < ranking.size(); i++) {
                    var entry = ranking.get(i);
                    sender.sendMessage(
                        Component.text(
                            SkillsCopy.commandSkillLeaderboardEntry(
                                i + 1, entry.name(), entry.powerLevel()),
                            NamedTextColor.GRAY));
                  }
                },
                runtime.context().scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  int topTowns(CommandSender sender) {
    var rankingsOpt = runtime.context().services().find(TownSkillRankings.class);
    if (rankingsOpt.isEmpty()) {
      sender.sendMessage(SkillSay.info(SkillsCopy.commandTownRankingsUnavailable()));
      return Command.SINGLE_SUCCESS;
    }
    var _ =
        rankingsOpt
            .orElseThrow()
            .topTowns(runtime.config().leaderboardSize())
            .whenCompleteAsync(
                (towns, failure) -> {
                  if (failure != null) {
                    error(sender, failure);
                    return;
                  }
                  sender.sendMessage(SkillSay.info(SkillsCopy.commandTownRankingsHeader()));
                  for (int i = 0; i < towns.size(); i++) {
                    var town = towns.get(i);
                    sender.sendMessage(
                        Component.text(
                            String.format(
                                Locale.ROOT,
                                "  %d. %s — %d power (%d members, avg %.1f)",
                                i + 1,
                                town.townName(),
                                town.totalPowerLevel(),
                                town.memberCount(),
                                town.averagePowerLevel()),
                            NamedTextColor.GRAY));
                  }
                },
                runtime.context().scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  int town(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(SkillSay.info(SkillsCopy.commandTownPlayersOnly()));
      return Command.SINGLE_SUCCESS;
    }
    var rankingsOpt = runtime.context().services().find(TownSkillRankings.class);
    if (rankingsOpt.isEmpty()) {
      sender.sendMessage(SkillSay.info(SkillsCopy.commandTownRankingsUnavailable()));
      return Command.SINGLE_SUCCESS;
    }
    var _ =
        rankingsOpt
            .orElseThrow()
            .townSummary(player.getUniqueId())
            .whenCompleteAsync(
                (summaryOpt, failure) -> {
                  if (failure != null) {
                    error(sender, failure);
                    return;
                  }
                  if (summaryOpt.isEmpty()) {
                    sender.sendMessage(SkillSay.info(SkillsCopy.commandTownNotInTown()));
                    return;
                  }
                  var town = summaryOpt.orElseThrow();
                  String topSkillText =
                      town.topSkill()
                          .map(Skill::displayName)
                          .orElseGet(SkillsCopy::commandTownTopSkillNone);
                  sender.sendMessage(
                      SkillSay.info(
                          String.format(
                              Locale.ROOT,
                              "%s — Total Power: %d • Members: %d • Avg: %.1f • Top Skill: %s",
                              town.townName(),
                              town.totalPowerLevel(),
                              town.memberCount(),
                              town.averagePowerLevel(),
                              topSkillText)));
                },
                runtime.context().scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  int gifts(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(SkillSay.info(SkillsCopy.commandGiftsPlayersOnly()));
      return Command.SINGLE_SUCCESS;
    }
    menus.openGifts(player);
    return Command.SINGLE_SUCCESS;
  }

  int settings(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(SkillSay.info(SkillsCopy.commandSettingsPlayersOnly()));
      return Command.SINGLE_SUCCESS;
    }
    menus.openPreferences(player);
    return Command.SINGLE_SUCCESS;
  }

  /** Switches the sender's abilities, passives, and personal skill notifications on or off. */
  int setSkillsEnabled(CommandSender sender, boolean enabled) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          SkillSay.info(SkillsCopy.commandTogglePlayersOnly(enabled ? "enable" : "disable")));
      return Command.SINGLE_SUCCESS;
    }
    var id = player.getUniqueId();
    if (runtime.skillsAlreadySet(id, enabled)) {
      player.sendMessage(
          SkillSay.info(
              enabled ? SkillsCopy.commandAlreadyEnabled() : SkillsCopy.commandAlreadyDisabled()));
      return Command.SINGLE_SUCCESS;
    }
    var _ =
        runtime
            .updatePreferences(id, current -> current.withSkillsEnabled(enabled))
            .whenCompleteAsync(
                (_, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error(SkillsCopy.commandSettingsSaveFailed()));
                    return;
                  }
                  player.sendMessage(
                      enabled
                          ? SkillSay.success(SkillsCopy.commandEnabled())
                          : SkillSay.info(SkillsCopy.commandDisabled()));
                },
                runtime.context().scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  private record LoadoutRequest(Player player, Skill skill, String slotInput, String perkId) {}

  private Optional<SkillLoadout> resolveLoadoutUpdate(LoadoutRequest req) {
    String normalized = req.slotInput().toLowerCase(Locale.ROOT);
    return switch (normalized) {
      case "ability" -> resolveAbilityUpdate(req);
      case "spec1" -> resolveSpecUpdate(req, PerkKind.SPECIALIZATION_1);
      case "spec2" -> resolveSpecUpdate(req, PerkKind.SPECIALIZATION_2);
      default -> {
        req.player().sendMessage(SkillSay.error(SkillsCopy.commandInvalidSlot()));
        yield Optional.empty();
      }
    };
  }

  private Optional<SkillLoadout> resolveAbilityUpdate(LoadoutRequest req) {
    var player = req.player();
    var skill = req.skill();
    var abilityOpt = AbilityRules.byId(req.perkId());
    if (abilityOpt.isEmpty() || abilityOpt.orElseThrow().skill() != skill) {
      player.sendMessage(
          SkillSay.error(SkillsCopy.commandUnknownAbility(req.perkId(), skill.displayName())));
      return Optional.empty();
    }
    var ability = abilityOpt.orElseThrow();
    int level = runtime.level(player.getUniqueId(), skill);
    if (level < ability.unlockLevel()) {
      player.sendMessage(
          SkillSay.error(SkillsCopy.commandUnlocksAt(ability.name(), ability.unlockLevel())));
      return Optional.empty();
    }
    var current = runtime.loadout(player.getUniqueId(), skill);
    return Optional.of(new SkillLoadout(ability.id(), current.specTier1(), current.specTier2()));
  }

  private Optional<SkillLoadout> resolveSpecUpdate(LoadoutRequest req, PerkKind kind) {
    var player = req.player();
    var skill = req.skill();
    var perkOpt = SkillPerkCatalog.byId(req.perkId());
    if (perkOpt.isEmpty()
        || perkOpt.orElseThrow().skill() != skill
        || perkOpt.orElseThrow().kind() != kind) {
      player.sendMessage(
          SkillSay.error(SkillsCopy.commandUnknownSpec(req.perkId(), skill.displayName())));
      return Optional.empty();
    }
    var perk = perkOpt.orElseThrow();
    int level = runtime.level(player.getUniqueId(), skill);
    if (level < perk.unlockLevel()) {
      player.sendMessage(
          SkillSay.error(SkillsCopy.commandUnlocksAt(perk.name(), perk.unlockLevel())));
      return Optional.empty();
    }
    var current = runtime.loadout(player.getUniqueId(), skill);
    return Optional.of(
        kind == PerkKind.SPECIALIZATION_1
            ? new SkillLoadout(current.equippedActive(), perk.id(), current.specTier2())
            : new SkillLoadout(current.equippedActive(), current.specTier1(), perk.id()));
  }

  private void renderTextOverview(Player player, SkillProgress progress) {
    player.sendMessage(SkillSay.compactOverviewLine(progress, 0));
    for (var category : SkillCategory.values()) {
      var line =
          Component.text(
              SkillsCopy.commandTextCategoryHeader(category.displayName()),
              SkillSay.categoryColor(category));
      boolean first = true;
      for (var skill : Skill.values()) {
        if (skill.category() != category) {
          continue;
        }
        if (!first) {
          line = line.append(Component.text(" • ", NamedTextColor.DARK_GRAY));
        }
        first = false;
        line =
            line.append(
                    Component.text(
                        SkillsCopy.commandTextSkillEntry(skill.displayName()), NamedTextColor.GRAY))
                .append(Component.text(progress.level(skill), NamedTextColor.WHITE));
      }
      player.sendMessage(line);
    }
  }

  private void showTextDetail(Player player, Skill skill, SkillProgress progress) {
    int level = progress.level(skill);
    long xp = progress.experience().getOrDefault(skill, 0L);
    var tier = SkillTier.forLevel(level);
    var header =
        Component.text(skill.displayName(), SkillSay.categoryColor(skill.category()))
            .append(
                Component.text(
                    SkillsCopy.commandDetailHeaderTier(tier.displayName()),
                    SkillSay.tierColor(tier)))
            .append(
                Component.text(SkillsCopy.commandDetailHeaderLevel(level), NamedTextColor.WHITE))
            .append(
                SkillSay.progressBarComponent(
                    Experience.progressFraction(xp),
                    SkillSay.DEFAULT_BAR_WIDTH,
                    SkillSay.categoryColor(skill.category())));
    player.sendMessage(SkillSay.info(header));
    var loadout = runtime.loadout(player.getUniqueId(), skill);
    var effective = AbilityRules.effectiveActive(skill, level, loadout);
    player.sendMessage(
        Component.text(
            SkillsCopy.commandDetailActive(
                effective.map(a -> a.name()).orElseGet(SkillsCopy::commandDetailActiveLocked)),
            NamedTextColor.AQUA));
  }

  private static Optional<Skill> parseSkill(String input) {
    return Arrays.stream(Skill.values())
        .filter(value -> value.name().equalsIgnoreCase(input))
        .findFirst();
  }

  private static CompletableFuture<Suggestions> suggestSkills(SuggestionsBuilder suggestions) {
    var prefix = suggestions.getRemainingLowerCase();
    for (var skill : Skill.values()) {
      var name = skill.id();
      if (name.startsWith(prefix)) {
        suggestions.suggest(name);
      }
    }
    return suggestions.buildFuture();
  }

  private static CompletableFuture<Suggestions> suggestSlots(SuggestionsBuilder suggestions) {
    var prefix = suggestions.getRemainingLowerCase();
    for (var slot : List.of("ability", "spec1", "spec2")) {
      if (slot.startsWith(prefix)) {
        suggestions.suggest(slot);
      }
    }
    return suggestions.buildFuture();
  }

  private void error(CommandSender sender, Throwable failure) {
    runtime.context().logger().error("Skills command failed", failure);
    sender.sendMessage(SkillSay.error(SkillsCopy.commandUnavailable()));
  }
}
