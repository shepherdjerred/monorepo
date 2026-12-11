package com.shepherdjerred.thestorm.skills.adapter.integrations;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.HarmTarget;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.towns.NamedTown;
import com.shepherdjerred.thestorm.core.towns.TownDirectory;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.quests.app.QuestHooks;
import com.shepherdjerred.thestorm.quests.app.TitleAwards;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Tests QuestSkillBridge, EconomyBridge, and TownSkillRankings. */
final class QuestAndEconomyBridgeTest {

  @TempDir Path directory;

  private IntegrationsTestHarness harness;

  @BeforeEach
  void start() {
    harness = new IntegrationsTestHarness(directory);
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  @Test
  void questBridgeForwardsLevelUpsAndAwardsSkillXpAction() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var progressEvents = new ArrayList<String>();
    var actions = new HashMap<String, QuestHooks.CustomAction>();
    QuestHooks hooks =
        new QuestHooks() {
          @Override
          public void progress(Player player, String hook, int amount) {
            progressEvents.add(player.getName() + ":" + hook + ":" + amount);
          }

          @Override
          public void onAction(String hook, CustomAction action) {
            actions.put(hook, action);
          }

          @Override
          public void awardTitlesWith(TitleAwards awards) {
            throw new AssertionError("the skills bridge must not install quest title awards");
          }
        };

    new QuestSkillBridge(harness.runtime, harness.signals, hooks);

    harness.signals.publish(new SkillLevelUp(alice.getUniqueId(), Skill.MINING, 4, 7));
    assertThat(progressEvents).containsExactly("Alice:skill_level_mining:3");

    var skillXpAction = Objects.requireNonNull(actions.get("skill_xp"));
    skillXpAction.run(alice, "mining:250");
    skillXpAction.run(alice, "invalid_format");
    skillXpAction.run(alice, "mining:-10");
    harness.server.getScheduler().performTicks(1);

    assertThat(harness.levels.awards).containsExactly("Alice:MINING:250");
  }

  @Test
  void economyBridgeAwardsIdempotentCrystalsAndFormats() {
    var transfers = new ArrayList<KeyedTransfer>();
    Wallets wallets =
        new Wallets() {
          @Override
          public CompletableFuture<Money> balance(AccountId account, CurrencyId currency) {
            return CompletableFuture.completedFuture(Money.zero(currency));
          }

          @Override
          public CompletableFuture<Result<Receipt, EconomyError>> transfer(
              AccountId from, AccountId to, Money amount, String reason) {
            return CompletableFuture.completedFuture(
                Result.ok(new Receipt(1L, from, to, amount, reason, Instant.EPOCH)));
          }

          @Override
          public CompletableFuture<Result<Receipt, EconomyError>> transferOnce(
              KeyedTransfer transfer) {
            transfers.add(transfer);
            return CompletableFuture.completedFuture(
                Result.ok(
                    new Receipt(
                        1L,
                        transfer.from(),
                        transfer.to(),
                        transfer.amount(),
                        transfer.reason(),
                        Instant.EPOCH)));
          }

          @Override
          public CompletableFuture<Optional<Receipt>> receiptFor(UUID key) {
            return CompletableFuture.completedFuture(Optional.empty());
          }

          @Override
          public CompletableFuture<List<Standing>> top(CurrencyId currency, int limit) {
            return CompletableFuture.completedFuture(List.of());
          }
        };
    MoneyFormatter formatter =
        new MoneyFormatter() {
          @Override
          public String words(Money amount) {
            return amount.amount() + " crystals";
          }

          @Override
          public String symbol(Money amount) {
            return amount.amount() + " CR";
          }
        };

    var bridge = new EconomyBridge(Optional.of(wallets), Optional.of(formatter));
    var playerId = UUID.randomUUID();
    assertThat(bridge.awardMilestoneCrystals(playerId, "mining:100", 500).join()).isTrue();
    assertThat(bridge.awardMilestoneCrystals(playerId, "mining:100", 500).join()).isTrue();
    assertThat(transfers).hasSize(2);
    assertThat(transfers.get(0).key()).isEqualTo(transfers.get(1).key());
    assertThat(transfers.get(0).amount()).isEqualTo(Money.crystals(500));
    assertThat(bridge.format(500)).isEqualTo("500 crystals");

    var disabled = new EconomyBridge(Optional.empty(), Optional.empty());
    assertThat(disabled.awardMilestoneCrystals(playerId, "mining:100", 500).join()).isFalse();
    assertThat(disabled.format(1)).isEqualTo("1 crystal");
  }

  @Test
  void townRankingsWiresProtectionAndAggregatesTownSkills() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var bob = harness.playerIn(world, "Bob");
    var charlie = harness.playerIn(world, "Charlie");
    var deniedBlock = world.getBlockAt(10, 5, 10);
    var allowedBlock = world.getBlockAt(20, 5, 20);

    var aegisId = UUID.randomUUID();
    var harborId = UUID.randomUUID();

    harness.levels.stored.put(
        alice.getUniqueId(), new SkillProgress(Map.of(Skill.MINING, Experience.required(100))));
    harness.levels.stored.put(
        bob.getUniqueId(), new SkillProgress(Map.of(Skill.MINING, Experience.required(50))));
    harness.levels.stored.put(
        charlie.getUniqueId(), new SkillProgress(Map.of(Skill.SWORDS, Experience.required(80))));

    var rankings =
        new TownSkillRankings(
            harness.runtime,
            harness.levels,
            new TownSkillRankings.Ports(
                Optional.of(denyingProtection(deniedBlock)),
                Optional.of(
                    stubTownRead(
                        aegisId,
                        List.of(alice.getUniqueId(), bob.getUniqueId()),
                        harborId,
                        List.of(charlie.getUniqueId()))),
                Optional.of(player ->
                    player.equals(alice.getUniqueId()) || player.equals(bob.getUniqueId())
                        ? Optional.of(aegisId)
                        : Optional.of(harborId)),
                Optional.of(stubDirectory(aegisId, harborId))));

    assertThat(harness.runtime.canBreak(alice, deniedBlock)).isFalse();
    assertThat(harness.runtime.canBreak(alice, allowedBlock)).isTrue();

    var summary = rankings.townSummary(alice.getUniqueId()).join().orElseThrow();
    assertThat(summary.townName()).isEqualTo("Aegis");
    assertThat(summary.memberCount()).isEqualTo(2);
    assertThat(summary.totalPowerLevel()).isEqualTo(150L);
    assertThat(summary.averagePowerLevel()).isCloseTo(75.0, within(0.01));
    assertThat(summary.topSkill()).contains(Skill.MINING);

    var top = rankings.topTowns(5).join();
    assertThat(top).hasSize(2);
    assertThat(top.get(0).townName()).isEqualTo("Aegis");
    assertThat(top.get(1).townName()).isEqualTo("Harbor");
    assertThat(top.get(1).topSkill()).contains(Skill.SWORDS);
  }

  private static Protection denyingProtection(org.bukkit.block.Block deniedBlock) {
    return new Protection() {
      @Override
      public Decision check(UUID player, ProtectedAction action, Location location) {
        return location.getBlock().equals(deniedBlock)
            ? new Decision.Denied(Component.text("Protected"))
            : Decision.allowed();
      }

      @Override
      public Decision checkHarm(
          UUID attacker, Location attackerAt, HarmTarget target, Location victimAt) {
        return Decision.allowed();
      }

      @Override
      public boolean sameLand(Location a, Location b) {
        return true;
      }

      @Override
      public boolean isPreserved(Location location) {
        return false;
      }
    };
  }

  private static TownRead stubTownRead(
      UUID aegisId, List<UUID> aegisMembers, UUID harborId, List<UUID> harborMembers) {
    return new TownRead() {
      @Override
      public Listing list(int limit) {
        return page(1, limit);
      }

      @Override
      public Listing page(int page, int limit) {
        if (page > 1) {
          return new Listing(2, List.of());
        }
        return new Listing(
            2, List.of(new TownSummary("Aegis", 2, 10), new TownSummary("Harbor", 1, 5)));
      }

      @Override
      public Optional<TownSummary> info(String name) {
        return Optional.empty();
      }

      @Override
      public OptionalInt claims(UUID player) {
        return OptionalInt.empty();
      }

      @Override
      public List<UUID> members(UUID townId) {
        if (townId.equals(aegisId)) {
          return aegisMembers;
        }
        if (townId.equals(harborId)) {
          return harborMembers;
        }
        return List.of();
      }
    };
  }

  private static TownDirectory stubDirectory(UUID aegisId, UUID harborId) {
    return name -> {
      if ("Aegis".equalsIgnoreCase(name)) {
        return Optional.of(new NamedTown(aegisId, "Aegis"));
      }
      if ("Harbor".equalsIgnoreCase(name)) {
        return Optional.of(new NamedTown(harborId, "Harbor"));
      }
      return Optional.empty();
    };
  }
}
