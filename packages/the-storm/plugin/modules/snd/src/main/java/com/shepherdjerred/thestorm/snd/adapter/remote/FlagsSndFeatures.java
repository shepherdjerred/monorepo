package com.shepherdjerred.thestorm.snd.adapter.remote;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import com.shepherdjerred.thestorm.core.flags.FlagsClient;
import com.shepherdjerred.thestorm.snd.app.SndFeatures;
import java.net.URI;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

/**
 * Evaluates the managed Red Warfare feature flags, which are server-wide, without blocking Paper's
 * main thread: each is evaluated with the rwf map world as context. The identifiers are checked
 * against the shared flag inventory at build time.
 */
public final class FlagsSndFeatures implements SndFeatures.Source {

  private static final String MATCH_FLOW_FLAG_KEY = "the-storm-snd-match-flow-enabled";
  private static final String CARRY_OVER_FLAG_KEY = "the-storm-snd-carry-over-enabled";
  private static final String DEATH_FEED_FLAG_KEY = "the-storm-snd-death-feed-enabled";
  private static final String TEAM_CHAT_FLAG_KEY = "the-storm-snd-team-chat-enabled";
  private static final String SPECTATOR_TOOLS_FLAG_KEY = "the-storm-snd-spectator-tools-enabled";
  private static final String BOMB_EFFECTS_FLAG_KEY = "the-storm-snd-bomb-effects-enabled";
  private static final String STATS_FLAG_KEY = "the-storm-snd-stats-enabled";
  private static final String HOST_SETTINGS_FLAG_KEY = "the-storm-snd-host-settings-enabled";
  private static final String CANDIDATE_VISITS_FLAG_KEY = "the-storm-snd-candidate-visits-enabled";
  private static final String RESTART_FLAG_KEY = "the-storm-snd-restart-enabled";
  private static final String BOT_CHEATS_FLAG_KEY = "the-storm-snd-bot-cheats-enabled";

  private final FlagsClient client;
  private final String world;
  private volatile SndFeatures lastKnown;

  /**
   * @param base the Flags server address
   * @param deployment the Flags deployment ({@code <catalog>/<stage>})
   * @param world the rwf map world, sent as evaluation context
   */
  public FlagsSndFeatures(URI base, String deployment, String world) {
    this.client = new FlagsClient(base, deployment);
    this.world = world;
    var defaultOn = "prod".equals(client.stage());
    this.lastKnown =
        new SndFeatures(
            false, false, false, false, false, false, false, defaultOn, defaultOn, false, false);
  }

  @Override
  public CompletableFuture<SndFeatures> evaluate() {
    var previous = lastKnown;
    var flow = flag(MATCH_FLOW_FLAG_KEY, previous.matchFlow());
    var carry = flag(CARRY_OVER_FLAG_KEY, previous.carryOver());
    var feed = flag(DEATH_FEED_FLAG_KEY, previous.deathFeed());
    var chat = flag(TEAM_CHAT_FLAG_KEY, previous.teamChat());
    var spectate = flag(SPECTATOR_TOOLS_FLAG_KEY, previous.spectatorTools());
    var bombs = flag(BOMB_EFFECTS_FLAG_KEY, previous.bombEffects());
    var stats = flag(STATS_FLAG_KEY, previous.stats());
    var host = flag(HOST_SETTINGS_FLAG_KEY, previous.hostSettings());
    var visits = flag(CANDIDATE_VISITS_FLAG_KEY, previous.candidateVisits());
    var restart = flag(RESTART_FLAG_KEY, previous.restart());
    var cheats = flag(BOT_CHEATS_FLAG_KEY, previous.botCheats());
    return CompletableFuture.allOf(
            flow, carry, feed, chat, spectate, bombs, stats, host, visits, restart, cheats)
        .thenApply(ignored -> {
          var resolved =
              new SndFeatures(
                  flow.join(),
                  carry.join(),
                  feed.join(),
                  chat.join(),
                  spectate.join(),
                  bombs.join(),
                  stats.join(),
                  host.join(),
                  visits.join(),
                  restart.join(),
                  cheats.join());
          lastKnown = resolved;
          return resolved;
        });
  }

  private CompletableFuture<Boolean> flag(String key, boolean fallback) {
    return client
        .evaluateCompatible(
            key, key.replace("the-storm-snd-", "the-storm-rwf-"), Map.of("world", world))
        .exceptionally(failure -> {
          var cause = FlagProviderUnavailableException.unwrap(failure);
          if ("prod".equals(client.stage()) && cause instanceof FlagProviderUnavailableException) {
            System.getLogger(FlagsSndFeatures.class.getName())
                .log(
                    System.Logger.Level.WARNING,
                    "Flag provider unavailable; retaining the last value or declared default for {0}",
                    key);
            return fallback;
          }
          throw new java.util.concurrent.CompletionException(cause);
        });
  }

  @Override
  public void close() {
    client.close();
  }
}
