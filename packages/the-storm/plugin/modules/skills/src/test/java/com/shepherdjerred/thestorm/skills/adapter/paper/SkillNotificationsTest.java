package com.shepherdjerred.thestorm.skills.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import java.nio.file.Path;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Covers which skill level-ups reach chat, the one-time hint, and the quiet preferences. */
final class SkillNotificationsTest {

  @TempDir Path directory;

  private SkillsTestHarness harness;

  @BeforeEach
  void start() {
    harness = new SkillsTestHarness(directory);
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  @Test
  void ordinaryLevelUpStaysOnTheActionBarButStillFiresTheHook() {
    var alice = player("Alice", SkillPreferences.defaults());
    harness.setLevel(alice, Skill.MINING, 11);

    levelTo(alice, Skill.MINING, 12);

    assertThat(SkillsTestHarness.chat(alice)).isEmpty();
    assertThat(SkillsTestHarness.actionBar(alice))
        .singleElement()
        .asString()
        .contains("Mining XP", "Lv 12");
    assertThat(harness.levelUps)
        .singleElement()
        .satisfies(levelUp -> assertThat(levelUp.to()).isEqualTo(12));
  }

  @Test
  void milestoneLevelUpPostsToChatWithAOneTimeHint() {
    var alice = player("Alice", SkillPreferences.defaults());
    harness.setLevel(alice, Skill.MINING, 19);

    levelTo(alice, Skill.MINING, 20);
    assertThat(SkillsTestHarness.chat(alice))
        .containsExactly(
            "[Skills]: Mining reached level 20!", "[Skills]: Too noisy? /skills settings");
    assertThat(harness.runtime.preferences(alice.getUniqueId()).hintShown()).isTrue();
    assertThat(harness.preferences.get(alice.getUniqueId()).join().hintShown()).isTrue();

    levelTo(alice, Skill.MINING, 30);
    assertThat(SkillsTestHarness.chat(alice)).containsExactly("[Skills]: Mining reached level 30!");
    assertThat(harness.levelUps).hasSize(2);
  }

  @Test
  void unlockLevelOffTheTenthLevelPostsToChat() {
    var alice = player("Alice", SkillPreferences.defaults().withHintShown(true));
    harness.setLevel(alice, Skill.MINING, 24);

    levelTo(alice, Skill.MINING, 25);

    assertThat(SkillsTestHarness.chat(alice)).containsExactly("[Skills]: Mining reached level 25!");
  }

  @Test
  void mutedSkillChatKeepsMilestonesOutOfChat() {
    var alice = player("Alice", SkillPreferences.defaults().withChatNotifications(false));
    harness.setLevel(alice, Skill.MINING, 19);

    levelTo(alice, Skill.MINING, 20);

    assertThat(SkillsTestHarness.chat(alice)).isEmpty();
    assertThat(harness.runtime.preferences(alice.getUniqueId()).hintShown()).isFalse();
    assertThat(harness.levelUps).hasSize(1);
  }

  @Test
  void switchedOffSkillsStillLevelButStaySilent() {
    var alice = player("Alice", SkillPreferences.defaults().withSkillsEnabled(false));
    harness.setLevel(alice, Skill.MINING, 19);

    levelTo(alice, Skill.MINING, 20);

    assertThat(SkillsTestHarness.chat(alice)).isEmpty();
    assertThat(SkillsTestHarness.actionBar(alice)).isEmpty();
    assertThat(harness.runtime.level(alice.getUniqueId(), Skill.MINING)).isEqualTo(20);
    assertThat(harness.levelUps).hasSize(1);
  }

  private PlayerMock player(String name, SkillPreferences preferences) {
    var player = harness.playerIn(harness.server.getWorld("world"), name);
    harness.runtime.seedPreferences(player.getUniqueId(), preferences);
    return player;
  }

  /** The recording store answers each award with exactly that much XP for the skill. */
  private void levelTo(PlayerMock player, Skill skill, int level) {
    harness.runtime.awardUnfiltered(
        player.getUniqueId(), player.getName(), skill, (int) Experience.required(level));
    harness.server.getScheduler().performTicks(1);
  }
}
