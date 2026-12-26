package com.shepherdjerred.thestorm.tracks.adapter.paper;

import com.shepherdjerred.thestorm.economy.app.EarningTips;
import com.shepherdjerred.thestorm.tracks.app.PurchaseProblem;
import com.shepherdjerred.thestorm.tracks.domain.Explanations;
import java.time.InstantSource;
import java.util.List;
import org.bukkit.entity.Player;

/** Tells a player why a purchase was refused and, when it cost too much, how to earn crystals. */
public final class Refusals {

  private final Explanations explanations;
  private final InstantSource time;
  private final EarningTips tips;

  Refusals(Explanations explanations, InstantSource time, EarningTips tips) {
    this.explanations = explanations;
    this.time = time;
    this.tips = tips;
  }

  public void tell(Player player, List<PurchaseProblem> problems) {
    var now = time.instant();
    for (var problem : problems) {
      player.sendMessage(Replies.error(explanations.explain(problem, now)));
    }
    if (problems.stream().anyMatch(PurchaseProblem.CannotAfford.class::isInstance)) {
      tips.offer(player, player.getUniqueId());
    }
  }
}
