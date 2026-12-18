package com.shepherdjerred.thestorm.snd.adapter.discord;

import static com.shepherdjerred.thestorm.snd.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.snd.testing.Samples.BOT_1;
import static com.shepherdjerred.thestorm.snd.testing.Samples.MATCH;
import static com.shepherdjerred.thestorm.snd.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.chat.app.ChatLine;
import com.shepherdjerred.thestorm.chat.app.GlobalChat;
import com.shepherdjerred.thestorm.chat.app.Subscription;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.discord.app.DiscordConfig;
import com.shepherdjerred.thestorm.discord.app.DiscordGateway;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.discord.app.LinkedAccounts;
import com.shepherdjerred.thestorm.snd.app.MatchNotification;
import com.shepherdjerred.thestorm.snd.domain.combat.AttackType;
import com.shepherdjerred.thestorm.snd.domain.combat.Attribution;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.snd.domain.killstreak.Killstreak;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEffect;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot.CombatantView;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot.PhaseKind;
import com.shepherdjerred.thestorm.snd.domain.match.Notice;
import com.shepherdjerred.thestorm.snd.domain.match.NoticeKind;
import com.shepherdjerred.thestorm.snd.domain.match.Outcome;
import com.shepherdjerred.thestorm.snd.domain.match.Score;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.junit.jupiter.api.Test;

final class SndDiscordPostsTest {

  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/discord.yml");

  @Test
  void rendersHumanRwfMatchLifecycleThroughShippedDiscordConfig() throws Exception {
    var config =
        switch (StrictYaml.parse("discord.yml", Files.readString(SHIPPED), DiscordConfig.class)) {
          case Result.Ok<DiscordConfig, ?>(var ok) -> ok;
          case Result.Err<DiscordConfig, ?>(var problems) ->
              throw new AssertionError(problems.toString());
        };
    var posted = new ArrayList<String>();
    var relay = new DiscordRelay(config, recordingGateway(posted), dummyGame(), noLinks());
    var posts =
        new SndDiscordPosts(relay, Map.of("docks", "Docks"), ComponentLogger.logger("test"));

    var alice =
        new CombatantView(
            ALICE, "Alice", Optional.of(TeamColor.RED), Optional.empty(), true, false, Score.ZERO);
    var bot =
        new CombatantView(
            BOT_1,
            "Rusher",
            Optional.of(TeamColor.BLUE),
            Optional.empty(),
            true,
            false,
            Score.ZERO);

    posts.accept(notify(PhaseKind.LOBBY, T0, List.of(alice), List.of()));
    posts.accept(notify(PhaseKind.LIVE, T0.plusSeconds(10), List.of(alice, bot), List.of()));

    var aliceFour =
        new CombatantView(
            ALICE,
            "Alice",
            Optional.of(TeamColor.RED),
            Optional.empty(),
            true,
            false,
            new Score(4, 0, 4.0));
    posts.accept(
        notify(
            PhaseKind.LIVE,
            T0.plusSeconds(25),
            List.of(aliceFour, bot),
            List.of(
                new MatchEffect.Death(BOT_1, Attribution.of(Optional.of(ALICE), AttackType.MELEE)),
                new MatchEffect.KillstreakEarned(
                    ALICE, new Killstreak.Earned(Killstreak.SUPPLY_CRATE, 4)),
                new MatchEffect.Announce(
                    Notice.of(
                        NoticeKind.BOMB_ARMED, Map.of("team", "Red Team", "owner", "Blue Team"))),
                new MatchEffect.BombArmed("blue-bomb"),
                new MatchEffect.RecordStat(ALICE, "Armed"),
                new MatchEffect.Announce(
                    Notice.of(
                        NoticeKind.LAST_MAN_STANDING,
                        Map.of("player", "Alice", "team", "Red Team"))))));
    posts.accept(
        notifyEnded(
            T0.plusSeconds(70),
            List.of(aliceFour, bot),
            List.of(
                new MatchEffect.Explode("blue-bomb", new BlockPos(0, 64, 0)),
                new MatchEffect.BombRemoved("blue-bomb"),
                new MatchEffect.Announce(Notice.of(NoticeKind.BOMB_EXPLODED, "team", "Blue Team"))),
            new Outcome.Winner(TeamColor.RED)));

    assertThat(posted)
        .containsExactly(
            "**Alice** opened a Search and Destroy lobby. Join with `/snd join` on ts-mc.net",
            "Search and Destroy began on **Docks**: Alice",
            "S&D: **Alice** armed Blue Team's bomb!",
            "S&D: **Rusher** was murdered by **Alice**",
            "S&D: **Alice** is on a killstreak of **4** (supply crate)!",
            "S&D: **Alice** is last man standing for **Red Team**!",
            "S&D: **Blue Team**'s bomb exploded!",
            "Search and Destroy on **Docks**: **Red Team** won in 1m 0s. GG Alice"
                + "\n[LiveMap](https://livemap.ts-mc.net/) · [Stats](https://stats.ts-mc.net/)");
  }

  private static MatchNotification notify(
      PhaseKind phase, Instant now, List<CombatantView> combatants, List<MatchEffect> effects) {
    return new MatchNotification(
        new MatchEvent.Tick(now, Map.of()),
        effects,
        new MatchSnapshot(
            MATCH,
            phase,
            now,
            Optional.of("docks"),
            List.of(TeamColor.RED, TeamColor.BLUE),
            combatants,
            List.of(),
            Optional.empty(),
            Optional.empty(),
            Optional.empty(),
            Optional.empty()));
  }

  private static MatchNotification notifyEnded(
      Instant now, List<CombatantView> combatants, List<MatchEffect> effects, Outcome outcome) {
    return new MatchNotification(
        new MatchEvent.Tick(now, Map.of()),
        effects,
        new MatchSnapshot(
            MATCH,
            PhaseKind.ENDED,
            now,
            Optional.of("docks"),
            List.of(TeamColor.RED, TeamColor.BLUE),
            combatants,
            List.of(),
            Optional.empty(),
            Optional.of(outcome),
            Optional.empty(),
            Optional.empty()));
  }

  private static DiscordGateway recordingGateway(List<String> posted) {
    return new DiscordGateway() {
      @Override
      public void post(String text) {
        posted.add(text);
      }

      @Override
      public void ping(String text, List<String> roles) {
        posted.add(text);
      }

      @Override
      public void presence(String text) {}

      @Override
      public void dm(long discordUser, String text) {}

      @Override
      public java.util.concurrent.CompletableFuture<Void> dmNotifyConfirmed(
          long discordUser, String text) {
        throw new AssertionError("match posts never send a confirmed DM");
      }
    };
  }

  private static DiscordRelay.Game dummyGame() {
    GlobalChat chat =
        new GlobalChat() {
          @Override
          public Subscription subscribe(Consumer<ChatLine> listener) {
            return () -> {};
          }

          @Override
          public void broadcastExternal(String source, String author, String text) {}
        };
    Scheduler scheduler =
        new Scheduler() {
          @Override
          public void runOnMainThread(Runnable task) {
            task.run();
          }

          @Override
          public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
            return () -> {};
          }

          @Override
          public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
            return () -> {};
          }

          @Override
          public Executor mainThread() {
            return Runnable::run;
          }
        };
    return new DiscordRelay.Game(chat, scheduler, List::of, () -> T0);
  }

  private static LinkedAccounts noLinks() {
    return new LinkedAccounts() {
      @Override
      public Optional<Long> dmTarget(
          UUID player, com.shepherdjerred.thestorm.discord.app.DmCategory category) {
        return Optional.empty();
      }

      @Override
      public Optional<UUID> playerOf(long discordUser) {
        return Optional.empty();
      }
    };
  }
}
