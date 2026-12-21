package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import java.util.Set;
import java.util.TreeSet;

/** Tracks seasonal NPC eligibility as of the last world reconciliation. */
final class NpcSeasonalPresence {
  private final ActiveSeasons seasons;
  private Set<String> reconciledAbsent = Set.of();

  NpcSeasonalPresence(ActiveSeasons seasons) {
    this.seasons = seasons;
  }

  Set<String> unknownSeasons(Content content) {
    var unknown = seasons.unknown(content.seasons());
    if (unknown.isEmpty()) {
      seasons.reference("npcs", content.seasons());
    }
    return unknown;
  }

  boolean inSeason(NpcDefinition npc) {
    return npc.season()
        .map(event ->
            npc.roles().contains("shopkeeper")
                ? seasons.isShopOpen(event)
                : seasons.isActive(event))
        .orElse(true);
  }

  void reconciled(Content content) {
    reconciledAbsent = absent(content);
  }

  void reconcileIfChanged(Content content, Runnable reconcile) {
    if (!absent(content).equals(reconciledAbsent)) {
      reconcile.run();
    }
  }

  private Set<String> absent(Content content) {
    var result = new TreeSet<String>();
    for (var npc : content.npcs().values()) {
      if (!inSeason(npc)) {
        result.add(npc.id());
      }
    }
    return result;
  }
}
