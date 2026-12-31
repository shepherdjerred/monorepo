package com.shepherdjerred.thestorm.quests.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.npcs.app.NpcInteractEvent;
import com.shepherdjerred.thestorm.quests.domain.content.QuestContent;
import com.shepherdjerred.thestorm.quests.domain.model.Quest;
import java.util.HashSet;
import java.util.Set;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;

/** Counts each click that opens a conversation with a quest giver, without recording who. */
final class GiverVisits implements Listener {

  private final GameCounters counters;
  private final Set<String> givers;

  /** Givers are the NPCs who offer authored quests, and the board NPC. */
  GiverVisits(GameCounters counters, QuestContent content, String boardNpc) {
    this.counters = counters;
    var found = new HashSet<String>();
    content.quests().values().stream().map(Quest::giver).forEach(found::add);
    found.add(boardNpc);
    this.givers = Set.copyOf(found);
    counters.declare(GameCounter.QUEST_GIVER_VISITS, givers);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onInteract(NpcInteractEvent event) {
    var npc = event.npc().id();
    if (givers.contains(npc) && Humans.isHuman(event.player())) {
      counters.add(GameCounter.QUEST_GIVER_VISITS, npc, event.player().getWorld());
    }
  }
}
