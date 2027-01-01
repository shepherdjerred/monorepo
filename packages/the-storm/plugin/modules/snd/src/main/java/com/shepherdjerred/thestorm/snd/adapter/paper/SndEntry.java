package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.core.world.ArenaDeparture;
import com.shepherdjerred.thestorm.snd.app.JoinGate;
import com.shepherdjerred.thestorm.snd.app.SealedParticipants;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import org.bukkit.entity.Player;

/** Serializes the asynchronous checks before a join or watch request can capture a snapshot. */
final class SndEntry {
  private final PaperContext context;
  private final JoinGate gate;
  private final Map<UUID, Object> requests = new HashMap<>();

  SndEntry(PaperContext context, JoinGate gate) {
    this.context = context;
    this.gate = gate;
  }

  void start(Player player, Consumer<Player> enter) {
    var id = player.getUniqueId();
    var request = new Object();
    requests.put(id, request);
    context.onMain(
        gate.allows(id),
        allowed -> {
          if (!current(player, request)) return;
          if (!allowed || outside(player)) {
            requests.remove(id);
            Texts.error(
                player, allowed ? SndCopy.commandJoinSealedWorld() : SndCopy.commandJoinNotOpen());
            return;
          }
          var departure = context.services().find(ArenaDeparture.class);
          if (departure.isPresent()) {
            departure.orElseThrow().prepare(player, ready -> finish(player, request, ready, enter));
          } else {
            finish(player, request, true, enter);
          }
        },
        "evaluate the rwf join flag for " + player.getName());
  }

  void cancel(Player player) {
    requests.remove(player.getUniqueId());
  }

  private boolean current(Player player, Object request) {
    if (player.isOnline()) return request.equals(requests.get(player.getUniqueId()));
    requests.remove(player.getUniqueId(), request);
    return false;
  }

  private void finish(Player player, Object request, boolean ready, Consumer<Player> enter) {
    if (!current(player, request)) return;
    cancel(player);
    if (!ready) Texts.error(player, SndCopy.commandJoinArenaRestore());
    else if (outside(player)) Texts.error(player, SndCopy.commandJoinSealedWorld());
    else enter.accept(player);
  }

  private boolean outside(Player player) {
    var world = player.getWorld();
    return SealedParticipants.blocked(context.sealed().isSealed(world), context.ours(world));
  }
}
