package com.shepherdjerred.thestorm.skills.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.core.world.ArenaSessions.Duel;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class DuelSkillsTest {
  @TempDir Path directory;

  private static final class Contest implements ArenaSessions {
    private final Map<UUID, Duel> players = new HashMap<>();

    @Override
    public boolean contains(UUID player) {
      return players.containsKey(player);
    }

    @Override
    public Optional<Duel> duel(UUID player) {
      return Optional.ofNullable(players.get(player));
    }

    @Override
    public boolean canHit(UUID attacker, UUID victim) {
      return !attacker.equals(victim) && contains(attacker) && contains(victim);
    }
  }

  @Test
  void weaponPassivesAndBleedOnlyReachTheCurrentOpponentInAnEnabledDuel() {
    try (var h = new SkillsTestHarness(directory, new SkillsTestHarness.FixedRandom(0.0))) {
      var attacker = h.playerIn(h.world, "Alice");
      var defender = h.playerIn(h.world, "Bob");
      var outsider = h.playerIn(h.world, "Outsider");
      attacker.setGameMode(GameMode.ADVENTURE);
      defender.setGameMode(GameMode.ADVENTURE);
      h.setLevel(attacker, Skill.SWORDS, 1000);
      attacker.getInventory().setItemInMainHand(new ItemStack(Material.IRON_SWORD));
      var contest = new Contest();
      h.context.services().provide(ArenaSessions.class, contest);
      h.server
          .getPluginManager()
          .registerEvents(new CombatListener(h.runtime, h.abilities), h.context.plugin());
      var id = attacker.getUniqueId();
      contest.players.put(id, new Duel(1, true, false, false));
      contest.players.put(defender.getUniqueId(), new Duel(2, true, false, false));
      assertThat(h.abilities.arm(attacker, Skill.SWORDS)).isFalse();
      defender.simulateDamage(4, attacker);
      assertThat(defender.getHealth()).isEqualTo(16);
      defender.setNoDamageTicks(0);
      contest.players.put(id, new Duel(3, true, true, false));
      contest.players.put(defender.getUniqueId(), new Duel(4, true, true, false));
      outsider.simulateDamage(4, attacker);
      assertThat(outsider.getHealth()).isEqualTo(16);
      assertThat(h.abilities.arm(attacker, Skill.SWORDS)).isTrue();
      defender.simulateDamage(4, attacker);
      double afterStrike = defender.getHealth();
      assertThat(afterStrike).isLessThan(12);
      assertThat(h.abilities.activeAbility(id, Skill.SWORDS)).isPresent();
      h.server.getScheduler().performTicks(21);
      double afterBleed = defender.getHealth();
      assertThat(afterBleed).isLessThan(afterStrike);
      contest.players.put(defender.getUniqueId(), new Duel(5, true, true, false));
      h.server.getScheduler().performTicks(21);
      assertThat(defender.getHealth()).isEqualTo(afterBleed);
      assertThat(h.levels.awards).isEmpty();
      assertThat(h.counters.drain().counts()).isEmpty();
    }
  }

  @Test
  void preparingAndNewLivesDoNotInheritArmingAbilitiesOrCooldowns() {
    try (var h = new SkillsTestHarness(directory)) {
      var player = h.playerIn(h.world, "Alice");
      var id = player.getUniqueId();
      var contest = new Contest();
      h.context.services().provide(ArenaSessions.class, contest);
      h.setLevel(player, Skill.AXES, 500);
      h.setLevel(player, Skill.MINING, 500);
      assertThat(h.abilities.arm(player, Skill.AXES)).isTrue();
      contest.players.put(id, new Duel(1, false, true, false));
      assertThat(h.abilities.activate(player, Skill.AXES)).isEmpty();
      contest.players.put(id, new Duel(1, true, true, false));
      assertThat(h.abilities.triggerIfArmed(player, Skill.AXES)).isEmpty();
      assertThat(h.abilities.activate(player, Skill.MINING)).isEmpty();
      assertThat(h.abilities.activate(player, Skill.AXES)).isPresent();
      assertThat(h.abilities.remainingCooldownSeconds(id, Skill.AXES)).isPositive();
      h.runtime.award(player, Skill.AXES, 100, SkillRuntime.XpContext.of(Skill.AXES, "duel"));
      assertThat(h.levels.awards).isEmpty();
      contest.players.put(id, new Duel(2, true, true, false));
      assertThat(h.abilities.activeAbility(id, Skill.AXES)).isEmpty();
      assertThat(h.abilities.activate(player, Skill.AXES)).isPresent();
      contest.players.clear();
      assertThat(h.abilities.activeAbility(id, Skill.AXES)).isEmpty();
      assertThat(h.abilities.remainingCooldownSeconds(id, Skill.AXES)).isZero();
    }
  }
}
