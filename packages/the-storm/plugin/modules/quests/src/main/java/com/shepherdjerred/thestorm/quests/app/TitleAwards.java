package com.shepherdjerred.thestorm.quests.app;

import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Gives the titles that {@code title ID} quest actions award. The titles module installs it with
 * {@link QuestHooks#awardTitlesWith}; quests cannot depend on titles, which reads quest
 * completions.
 */
public interface TitleAwards {

  /** Whether {@code titleId} is a title that can be awarded. */
  boolean exists(String titleId);

  /**
   * Gives {@code player} the title {@code titleId}, once; completes with whether it was new. The
   * titles module tells the player. Completes off the main thread.
   */
  CompletableFuture<Boolean> award(UUID player, String titleId, String note);
}
