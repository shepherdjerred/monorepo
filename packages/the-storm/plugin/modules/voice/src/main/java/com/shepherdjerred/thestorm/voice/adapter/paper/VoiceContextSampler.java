package com.shepherdjerred.thestorm.voice.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.snd.app.MatchView;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import com.shepherdjerred.thestorm.voice.app.VoiceSocialSnapshot;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Server;

/**
 * Samples main-thread social state (friends, towns, Mob Arena, Search and Destroy, vanish vision)
 * and refreshes the {@link ManagedGameplay#VOICE_CHAT} rollout flag so Simple Voice Chat's async
 * audio thread never touches Bukkit or network state.
 */
public final class VoiceContextSampler {

  private static final UUID SYSTEM_ACTOR = new UUID(0L, 0L);

  /** Optional upstream module read surfaces discovered at enable time. */
  public record Upstream(
      Optional<Friends> friends,
      Optional<TownMembership> towns,
      Optional<ArenaPresence> arenas,
      Optional<MatchView> snd) {}

  /** All read surfaces and runtime dependencies for sampling. */
  public record Sources(Upstream upstream, ManagedGameplay flags, ComponentLogger logger) {}

  private final Server server;
  private final Sources sources;
  private final AtomicReference<VoiceSocialSnapshot> latest =
      new AtomicReference<>(VoiceSocialSnapshot.EMPTY);
  private final AtomicBoolean voiceEnabled = new AtomicBoolean(true);

  public VoiceContextSampler(Server server, Sources sources) {
    this.server = server;
    this.sources = sources;
  }

  /** Refreshes the snapshot and rollout gate. Main thread only. */
  public void sample() {
    var friendsByPlayer = new HashMap<UUID, Set<UUID>>();
    var townByPlayer = new HashMap<UUID, UUID>();
    var arenaByPlayer = new HashMap<UUID, String>();
    var canSeeVanished = new HashSet<UUID>();
    var upstream = sources.upstream();

    for (var player : server.getOnlinePlayers()) {
      if (!Humans.isHuman(player)) {
        continue;
      }
      var id = player.getUniqueId();
      upstream.friends().ifPresent(friends -> friendsByPlayer.put(id, friends.friendsOf(id)));
      upstream
          .towns()
          .flatMap(towns -> towns.townIdOf(id))
          .ifPresent(townId -> townByPlayer.put(id, townId));
      upstream
          .arenas()
          .flatMap(arenas -> arenas.arenaOf(id))
          .ifPresent(arenaId -> arenaByPlayer.put(id, arenaId));
      if (player.hasPermission(PlayerVisibility.SEE)) {
        canSeeVanished.add(id);
      }
    }

    var sndParticipants = upstream.snd().map(MatchView::participantUuids).orElseGet(Set::of);
    latest.set(
        new VoiceSocialSnapshot(
            friendsByPlayer,
            townByPlayer,
            new VoiceSocialSnapshot.Games(arenaByPlayer, sndParticipants),
            canSeeVanished));

    var enabled =
        sources
            .flags()
            .nonblockingEnabled(
                ManagedGameplay.VOICE_CHAT,
                SYSTEM_ACTOR,
                true,
                failure ->
                    sources
                        .logger()
                        .warn("Voice chat feature flag unavailable; keeping default", failure));
    voiceEnabled.set(enabled);
  }

  /** Latest social snapshot. Any thread. */
  public VoiceSocialSnapshot snapshot() {
    return latest.get();
  }

  /** Latest resolved state of {@link ManagedGameplay#VOICE_CHAT}. Any thread. */
  public boolean featureEnabled() {
    return voiceEnabled.get();
  }
}
