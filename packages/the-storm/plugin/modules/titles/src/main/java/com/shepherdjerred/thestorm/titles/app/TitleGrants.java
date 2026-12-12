package com.shepherdjerred.thestorm.titles.app;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Gives players the titles declared under {@code granted} in {@code titles.yml}: quest rewards and
 * seasonal event titles. A grant is stored in the plugin database and kept for good, so a granted
 * title stays unlocked whatever else changes. Provided by the titles module; the seasonal module
 * requires it, and quests reach it through {@code QuestHooks.awardTitlesWith}.
 */
public interface TitleGrants {

  /**
   * Gives {@code player} the title {@code titleId}, once. Granting a title the player already has
   * changes nothing and completes with {@code false}; the first grant completes with {@code true},
   * and an online player is told on the main thread, with a button to equip it. The future
   * completes off the main thread.
   *
   * @param note why it was given, for the audit trail, such as {@code quest:for-science}
   * @throws IllegalArgumentException if {@code titleId} is not a granted title in {@code
   *     titles.yml}, or {@code note} is blank
   */
  CompletableFuture<Boolean> grant(UUID player, String titleId, String note);

  /** The ids of every title {@code player} has been given. Completes off the main thread. */
  CompletableFuture<Set<String>> granted(UUID player);

  /** Whether {@code titleId} is a granted title in {@code titles.yml}, for content checks. */
  boolean grantable(String titleId);
}
