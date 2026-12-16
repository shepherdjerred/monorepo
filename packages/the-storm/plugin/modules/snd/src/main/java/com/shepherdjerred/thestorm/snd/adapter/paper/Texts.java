package com.shepherdjerred.thestorm.snd.adapter.paper;

import static java.util.Map.entry;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.snd.app.ActionRefusal;
import com.shepherdjerred.thestorm.snd.app.MatchRestart;
import com.shepherdjerred.thestorm.snd.app.PayoutService;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.domain.match.MatchError;
import com.shepherdjerred.thestorm.snd.domain.match.Notice;
import com.shepherdjerred.thestorm.snd.domain.match.NoticeKind;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Server;
import org.jspecify.annotations.Nullable;

/** Renders the match's messages in the house style, with Red Warfare's wording. */
final class Texts {

  static final String LABEL = SndCopy.label();

  /** Told to every human as they enter, as the recording disclosure. */
  static final String RECORDING_DISCLOSURE = SndCopy.noticeRecordingDisclosure();

  private static final Set<NoticeKind> GOOD =
      EnumSet.of(
          NoticeKind.KIT_PICKED,
          NoticeKind.GAME_BEGUN,
          NoticeKind.BOMB_DEFUSED,
          NoticeKind.NUKE_DEFUSED,
          NoticeKind.TEAM_WINS,
          NoticeKind.CREDITS_GIVEN);

  private static final Set<NoticeKind> BAD =
      EnumSet.of(
          NoticeKind.COUNTDOWN_CANCELLED,
          NoticeKind.BOMB_ARMED,
          NoticeKind.NUKE_ARMED,
          NoticeKind.FUSE_WARNING,
          NoticeKind.BOMB_EXPLODED,
          NoticeKind.NUKE_EXPLODED,
          NoticeKind.TEAM_DEFEATED,
          NoticeKind.POISON_WARNING,
          NoticeKind.POISON_BEGUN,
          NoticeKind.STOPPED,
          NoticeKind.AFK_PENALTY);

  private static final Map<MatchError, String> ERRORS =
      Map.ofEntries(
          entry(MatchError.ALREADY_JOINED, SndCopy.errorAlreadyJoined()),
          entry(MatchError.IN_PROGRESS, SndCopy.errorInProgress()),
          entry(MatchError.FULL, SndCopy.errorFull()),
          entry(MatchError.NOT_A_MEMBER, SndCopy.errorNotAMember()),
          entry(MatchError.NOT_PRE_GAME, SndCopy.errorNotPreGame()),
          entry(MatchError.UNKNOWN_KIT, SndCopy.errorUnknownKit()),
          entry(MatchError.KIT_LOCKED, SndCopy.errorKitLocked()),
          entry(MatchError.NO_MAP, SndCopy.errorNoMap()),
          entry(MatchError.MAP_LOCKED, SndCopy.errorMapLocked()),
          entry(MatchError.TOO_FEW_PLAYERS, SndCopy.errorTooFewPlayers()),
          entry(MatchError.NOT_LIVE, SndCopy.errorNotLive()),
          entry(MatchError.NOT_ALIVE, SndCopy.errorNotAlive()),
          entry(MatchError.UNKNOWN_BOMB, SndCopy.errorUnknownBomb()),
          entry(MatchError.BOMB_DESTROYED, SndCopy.errorBombDestroyed()),
          entry(MatchError.CANNOT_ARM_OWN_BOMB, SndCopy.errorCannotArmOwnBomb()),
          entry(MatchError.CANNOT_DEFUSE_ENEMY_BOMB, SndCopy.errorCannotDefuseEnemyBomb()),
          entry(MatchError.CANNOT_DEFUSE_OWN_NUKE, SndCopy.errorCannotDefuseOwnNuke()),
          entry(MatchError.NOT_RESETTING, SndCopy.errorNotResetting()),
          entry(MatchError.ALREADY_RESETTING, SndCopy.errorAlreadyResetting()),
          entry(MatchError.NO_BALLOT, SndCopy.errorNoBallot()),
          entry(MatchError.BALLOT_ALREADY_OPEN, SndCopy.errorBallotAlreadyOpen()),
          entry(MatchError.NOT_ON_BALLOT, SndCopy.errorNotOnBallot()),
          entry(MatchError.VOTE_CLOSED, SndCopy.errorVoteClosed()),
          entry(MatchError.NOTHING_TO_SKIP, SndCopy.errorNothingToSkip()),
          entry(MatchError.UNKNOWN_TEAM, SndCopy.errorUnknownTeam()));

  private static final Map<ActionRefusal, String> REFUSALS =
      Map.ofEntries(
          entry(ActionRefusal.NOT_A_MEMBER, describe(MatchError.NOT_A_MEMBER)),
          entry(ActionRefusal.NO_ENTITY, SndCopy.refusalNoEntity()),
          entry(ActionRefusal.NOT_ALIVE, describe(MatchError.NOT_ALIVE)),
          entry(ActionRefusal.NOT_LIVE, describe(MatchError.NOT_LIVE)),
          entry(ActionRefusal.NOT_PRE_GAME, describe(MatchError.NOT_PRE_GAME)),
          entry(ActionRefusal.UNKNOWN_KIT, describe(MatchError.UNKNOWN_KIT)),
          entry(ActionRefusal.KIT_LOCKED, describe(MatchError.KIT_LOCKED)),
          entry(ActionRefusal.UNKNOWN_BOMB, describe(MatchError.UNKNOWN_BOMB)),
          entry(ActionRefusal.BOMB_DESTROYED, describe(MatchError.BOMB_DESTROYED)),
          entry(ActionRefusal.CANNOT_ARM_OWN_BOMB, describe(MatchError.CANNOT_ARM_OWN_BOMB)),
          entry(
              ActionRefusal.CANNOT_DEFUSE_ENEMY_BOMB,
              describe(MatchError.CANNOT_DEFUSE_ENEMY_BOMB)),
          entry(ActionRefusal.CANNOT_DEFUSE_OWN_NUKE, describe(MatchError.CANNOT_DEFUSE_OWN_NUKE)),
          entry(ActionRefusal.BOMB_OUT_OF_REACH, SndCopy.refusalBombOutOfReach()),
          entry(ActionRefusal.NO_FUSE, SndCopy.refusalNoFuse()),
          entry(ActionRefusal.OUT_OF_REACH, SndCopy.refusalOutOfReach()),
          entry(ActionRefusal.NO_LINE_OF_SIGHT, SndCopy.refusalNoLineOfSight()),
          entry(ActionRefusal.SAME_TEAM, SndCopy.refusalSameTeam()),
          entry(ActionRefusal.HIT_WINDOW, SndCopy.refusalHitWindow()),
          entry(ActionRefusal.NO_BOW, SndCopy.refusalNoBow()),
          entry(ActionRefusal.BAD_FORCE, SndCopy.refusalBadForce()),
          entry(ActionRefusal.NOTHING_TO_CONSUME, SndCopy.refusalNothingToConsume()),
          entry(ActionRefusal.FULL_HEALTH, SndCopy.refusalFullHealth()),
          entry(ActionRefusal.NO_TIME_MACHINE, SndCopy.refusalNoTimeMachine()),
          entry(
              ActionRefusal.COOLING_DOWN,
              com.shepherdjerred.thestorm.snd.domain.ability.kits.Rewind.UNSTABLE),
          entry(
              ActionRefusal.NO_LANDING,
              com.shepherdjerred.thestorm.snd.domain.ability.kits.Rewind.NO_LANDING));

  /** The name of the item that starts a new match, as the hotbar and the hints call it. */
  static final String RESTART_ITEM = SndCopy.restartItem();

  /** What a fallen member asking to join or watch is told while starting a new match is on. */
  static final String OUT_OF_MATCH = SndCopy.restartOutOfMatch(RESTART_ITEM);

  private static final Map<MatchRestart.Refusal, String> RESTART_REFUSALS =
      Map.ofEntries(
          entry(MatchRestart.Refusal.DISABLED, SndCopy.restartRefusalDisabled()),
          entry(MatchRestart.Refusal.NOT_UNDER_WAY, SndCopy.restartRefusalNotUnderWay()),
          entry(MatchRestart.Refusal.SHOWCASE, SndCopy.restartRefusalShowcase()),
          entry(MatchRestart.Refusal.HUMAN_FIGHTING, SndCopy.restartRefusalHumanFighting()),
          entry(MatchRestart.Refusal.NOT_OUT, SndCopy.restartRefusalNotOut()));

  private Texts() {}

  /** The notices that only go out with the death feed on. */
  static final Set<NoticeKind> DEATH_FEED =
      EnumSet.of(
          NoticeKind.DEATH,
          NoticeKind.KILL_ASSIST,
          NoticeKind.STOLEN_KILL,
          NoticeKind.KILLER_HEALTH);

  static void notice(Audience to, Notice notice) {
    if (notice.kind() == NoticeKind.DEATH) {
      to.sendMessage(death(notice));
      return;
    }
    var original = original(notice);
    if (original.isPresent()) {
      to.sendMessage(original.orElseThrow());
      return;
    }
    var text = Component.text(render(notice));
    var kind = notice.kind();
    if (GOOD.contains(kind)) {
      to.sendMessage(HouseStyle.success(LABEL, text));
    } else if (BAD.contains(kind)) {
      to.sendMessage(HouseStyle.error(LABEL, text));
    } else {
      to.sendMessage(HouseStyle.info(LABEL, text));
    }
  }

  /** Tells each online player charged the AFK penalty what was actually taken. */
  static void charged(Server server, List<PayoutService.Paid> paid) {
    for (var payment : paid) {
      var player = server.getPlayer(payment.player());
      if (payment.owed() < 0 && player != null) {
        notice(player, Notice.of(NoticeKind.AFK_PENALTY, "credits", -payment.paid()));
      }
    }
  }

  static void info(Audience to, String text) {
    to.sendMessage(HouseStyle.info(LABEL, Component.text(text)));
  }

  static void success(Audience to, String text) {
    to.sendMessage(HouseStyle.success(LABEL, Component.text(text)));
  }

  static void error(Audience to, String text) {
    to.sendMessage(HouseStyle.error(LABEL, Component.text(text)));
  }

  static void error(Audience to, MatchError error) {
    error(to, describe(error));
  }

  static void error(Audience to, ActionRefusal refusal) {
    error(to, describe(refusal));
  }

  private static final Map<NoticeKind, Function<Notice, String>> NOTICE_RENDERERS =
      Map.ofEntries(
          entry(NoticeKind.JOINED, n -> SndCopy.noticeJoined(value(n, "player"))),
          entry(NoticeKind.LEFT, n -> SndCopy.noticeLeft(value(n, "player"))),
          entry(NoticeKind.KIT_PICKED, n -> SndCopy.noticeKitPicked(value(n, "kit"))),
          entry(
              NoticeKind.COUNTDOWN,
              n -> SndCopy.noticeCountdown(time(Long.parseLong(value(n, "seconds"))))),
          entry(NoticeKind.COUNTDOWN_CANCELLED, n -> SndCopy.noticeCountdownCancelled()),
          entry(NoticeKind.GAME_BEGUN, n -> SndCopy.noticeGameBegun()),
          entry(NoticeKind.YOU_ARE_IN_TEAM, n -> SndCopy.noticeYouAreInTeam(value(n, "team"))),
          entry(
              NoticeKind.TEAM_SIZE,
              n -> SndCopy.noticeTeamSize(value(n, "count"), playersWord(n), value(n, "team"))),
          entry(
              NoticeKind.BOMB_ARMED,
              n -> SndCopy.noticeBombArmed(value(n, "team"), value(n, "owner"))),
          entry(NoticeKind.NUKE_ARMED, n -> SndCopy.noticeNukeArmed(value(n, "team"))),
          entry(NoticeKind.BOMB_DEFUSED, n -> SndCopy.noticeBombDefused(value(n, "team"))),
          entry(
              NoticeKind.NUKE_DEFUSED,
              n -> SndCopy.noticeNukeDefused(value(n, "team"), value(n, "owner"))),
          entry(
              NoticeKind.FUSE_WARNING,
              n ->
                  SndCopy.noticeFuseWarning(
                      time(Long.parseLong(value(n, "seconds"))),
                      value(n, "team"),
                      value(n, "bomb"))),
          entry(NoticeKind.BOMB_EXPLODED, n -> SndCopy.noticeBombExploded(value(n, "team"))),
          entry(NoticeKind.NUKE_EXPLODED, n -> SndCopy.noticeNukeExploded(value(n, "team"))),
          entry(NoticeKind.TEAM_DEFEATED, n -> SndCopy.noticeTeamDefeated(value(n, "team"))),
          entry(
              NoticeKind.LAST_MAN_STANDING, n -> SndCopy.noticeLastManStanding(value(n, "player"))),
          entry(NoticeKind.POISON_WARNING, n -> SndCopy.noticePoisonWarning()),
          entry(NoticeKind.POISON_BEGUN, n -> SndCopy.noticePoisonBegun()),
          entry(NoticeKind.TEAM_WINS, n -> SndCopy.noticeTeamWins(value(n, "team"))),
          entry(NoticeKind.DRAW, n -> SndCopy.noticeDraw()),
          entry(NoticeKind.STOPPED, n -> SndCopy.noticeStopped()),
          entry(
              NoticeKind.CREDITS_GIVEN,
              n -> SndCopy.noticeCreditsGiven(value(n, "credits"), creditWord(n))),
          entry(NoticeKind.AFK_PENALTY, n -> SndCopy.noticeAfkPenalty(value(n, "credits"))),
          entry(NoticeKind.DEATH, Texts::renderDeath),
          entry(NoticeKind.KILL_ASSIST, n -> SndCopy.noticeKillAssist(value(n, "share"))),
          entry(NoticeKind.STOLEN_KILL, n -> SndCopy.noticeStolenKill()),
          entry(NoticeKind.KILLER_HEALTH, n -> SndCopy.noticeKillerHealth(value(n, "hearts"))),
          entry(NoticeKind.BALLOT_OPEN, n -> SndCopy.noticeBallotOpen(value(n, "maps"))),
          entry(NoticeKind.VOTED, n -> SndCopy.noticeVoted(value(n, "map"))),
          entry(
              NoticeKind.MAP_CHOSEN,
              n -> SndCopy.noticeMapChosen(value(n, "map"), value(n, "author"), value(n, "votes"))),
          entry(NoticeKind.MAP_FAILED, n -> SndCopy.noticeMapFailed(value(n, "map"))),
          entry(
              NoticeKind.PREVIEW, n -> SndCopy.noticePreview(value(n, "map"), value(n, "author"))),
          entry(NoticeKind.FREEZE, n -> SndCopy.noticeFreeze(value(n, "seconds"))),
          entry(NoticeKind.REJOINED, n -> SndCopy.noticeRejoined(value(n, "team"))));

  /** The message for {@code notice}, placeholders filled, as plain text. */
  static String render(Notice notice) {
    return Objects.requireNonNull(NOTICE_RENDERERS.get(notice.kind())).apply(notice);
  }

  private static String renderDeath(Notice n) {
    return n.values()
        .getOrDefault("template", "{template}")
        .replace(KILLED, n.values().getOrDefault("killed", "?"))
        .replace(KILLER, n.values().getOrDefault("killer", "?"));
  }

  private static String playersWord(Notice notice) {
    return "1".equals(value(notice, "count"))
        ? SndCopy.noticeWordPlayer()
        : SndCopy.noticeWordPlayers();
  }

  private static String creditWord(Notice notice) {
    return "1".equals(value(notice, "credits"))
        ? SndCopy.noticeWordCredit()
        : SndCopy.noticeWordCredits();
  }

  /**
   * A duration as Red Warfare wrote it ({@code UtilNumber.getTime}): "1 minute, 30 seconds", "5
   * seconds", "1 second", or "no time at all".
   */
  static String time(long seconds) {
    var parts = new ArrayList<String>();
    long[][] units = {{3600, 0}, {60, 1}, {1, 2}};
    String[] names = {
      SndCopy.noticeUnitHour(), SndCopy.noticeUnitMinute(), SndCopy.noticeUnitSecond()
    };
    var left = Math.abs(seconds);
    for (var unit : units) {
      var amount = left / unit[0];
      left %= unit[0];
      if (amount > 0) {
        var name = names[(int) unit[1]];
        parts.add(
            amount == 1
                ? SndCopy.noticeTimePart(amount, name)
                : SndCopy.noticeTimePartPlural(amount, name));
      }
    }
    return parts.isEmpty() ? SndCopy.noticeTimeNone() : String.join(", ", parts);
  }

  /**
   * The notices Red Warfare broadcast itself, in its own colours and without the house label; empty
   * for the ones this port added (joining, the vote, the preview), which keep the house style.
   */
  static Optional<Component> original(Notice notice) {
    var kind = notice.kind();
    var plain = PLAIN.get(kind);
    if (plain != null) {
      return Optional.of(Component.text(render(notice), plain));
    }
    if (kind == NoticeKind.TEAM_WINS || kind == NoticeKind.LAST_MAN_STANDING) {
      return Optional.of(Component.text(render(notice), colorOf(value(notice, "team"))));
    }
    return Optional.ofNullable(mixed(notice));
  }

  /** Red Warfare's one-colour broadcasts, in their colour. */
  private static final Map<NoticeKind, NamedTextColor> PLAIN =
      Map.ofEntries(
          entry(NoticeKind.GAME_BEGUN, NamedTextColor.GOLD),
          entry(NoticeKind.KIT_PICKED, NamedTextColor.BLUE),
          entry(NoticeKind.COUNTDOWN, NamedTextColor.RED),
          entry(NoticeKind.POISON_WARNING, NamedTextColor.RED),
          entry(NoticeKind.POISON_BEGUN, NamedTextColor.RED),
          entry(NoticeKind.DRAW, NamedTextColor.GOLD),
          entry(NoticeKind.CREDITS_GIVEN, NamedTextColor.GOLD),
          entry(NoticeKind.KILL_ASSIST, NamedTextColor.DARK_RED),
          entry(NoticeKind.STOLEN_KILL, NamedTextColor.DARK_RED));

  /** Red Warfare's broadcasts that colour team names within gold text; null for the others. */
  private static @Nullable Component mixed(Notice notice) {
    var gold = NamedTextColor.GOLD;
    return switch (notice.kind()) {
      case YOU_ARE_IN_TEAM ->
          MiniCopy.render(
              SndCopy.richNoticeYouAreInTeam(),
              MiniCopy.component("team", team(value(notice, "team"))));
      case TEAM_SIZE ->
          MiniCopy.render(
              SndCopy.richNoticeTeamSize(),
              MiniCopy.text("count", value(notice, "count")),
              MiniCopy.text("players", playersWord(notice)),
              MiniCopy.component("team", team(value(notice, "team"))));
      case BOMB_ARMED ->
          Component.empty()
              .decoration(TextDecoration.OBFUSCATED, false)
              .append(magic())
              .append(named(" ", value(notice, "team"), ""))
              .append(Component.text(SndCopy.noticeBombArmedVerb(), gold))
              .append(named("", value(notice, "owner"), "'s"))
              .append(Component.text(SndCopy.noticeBombArmedSuffix(), gold))
              .append(magic());
      case NUKE_ARMED ->
          Component.empty()
              .decoration(TextDecoration.OBFUSCATED, false)
              .append(magic())
              .append(named(" ", value(notice, "team"), ""))
              .append(Component.text(SndCopy.noticeNukeArmedSuffix(), gold))
              .append(magic());
      case BOMB_DEFUSED ->
          MiniCopy.render(
              SndCopy.richNoticeBombDefused(),
              MiniCopy.component("team", team(value(notice, "team"))));
      case NUKE_DEFUSED ->
          MiniCopy.render(
              SndCopy.richNoticeNukeDefused(),
              MiniCopy.component("team", team(value(notice, "team"))),
              MiniCopy.component("owner", named("", value(notice, "owner"), "'s ")));
      case FUSE_WARNING ->
          MiniCopy.render(
              SndCopy.richNoticeFuseWarning(),
              MiniCopy.text("time", time(Long.parseLong(value(notice, "seconds")))),
              MiniCopy.component("team", named("", value(notice, "team"), "'s ")),
              MiniCopy.text("bomb", value(notice, "bomb")));
      case BOMB_EXPLODED ->
          MiniCopy.render(
              SndCopy.richNoticeBombExploded(),
              MiniCopy.component("team", named("", value(notice, "team"), "'s ")));
      case NUKE_EXPLODED ->
          MiniCopy.render(
              SndCopy.richNoticeNukeExploded(),
              MiniCopy.component("team", named("", value(notice, "team"), "'s ")));
      case TEAM_DEFEATED ->
          MiniCopy.render(
              SndCopy.richNoticeTeamDefeated(),
              MiniCopy.component("team", team(value(notice, "team"))));
      case KILLER_HEALTH ->
          MiniCopy.render(
              SndCopy.richNoticeKillerHealth(), MiniCopy.text("hearts", value(notice, "hearts")));
      default -> null;
    };
  }

  /**
   * Red Warfare's {@code /time} answer ({@code SearchAndDestroy.sendTimeProgress}): how long the
   * game has run and, until the poison bites, when it will, in grey chat lines.
   */
  static List<Component> timeProgress(Duration running, Optional<Duration> untilPoison) {
    var lines = new ArrayList<Component>();
    lines.add(
        Component.text(SndCopy.noticeTimeProgress(time(running.toSeconds())), NamedTextColor.GRAY));
    untilPoison
        .filter(left -> !left.isNegative() && !left.isZero())
        .ifPresent(left ->
            lines.add(
                Component.text(
                    SndCopy.noticeTimePoison(time(left.toSeconds())), NamedTextColor.GRAY)));
    return List.copyOf(lines);
  }

  /** The notice's {@code key}: every notice carries the values its wording names. */
  private static String value(Notice notice, String key) {
    return value(notice.values(), key);
  }

  private static String value(Map<String, String> values, String key) {
    return Objects.requireNonNull(values.get(key), () -> "a notice without " + key);
  }

  /** Red Warfare's obfuscated "ab" around an arming announcement. */
  private static Component magic() {
    return Component.text(
        SndCopy.noticeBombArmedMagic(), NamedTextColor.GOLD, TextDecoration.OBFUSCATED);
  }

  /** {@code team}'s name in its colour. */
  private static Component team(String team) {
    return Component.text(team, colorOf(team));
  }

  /** {@code before}, {@code team}'s name, and {@code after}, all in the team's colour. */
  private static Component named(String before, String team, String after) {
    return Component.text(before + team + after, colorOf(team));
  }

  /** A team's colour from its display name ("Red Team"). */
  private static NamedTextColor colorOf(String team) {
    return Arrays.stream(TeamColor.values())
        .filter(color -> color.displayName().equals(team))
        .findFirst()
        .map(Scoreboards::color)
        .orElse(NamedTextColor.GOLD);
  }

  private static final String KILLED = "%Killed%";
  private static final String KILLER = "%Killer%";

  /**
   * A death message as Red Warfare broadcast it: the attack type's line in yellow with the victim
   * and the killer in their team colours.
   */
  static Component death(Notice notice) {
    var template = notice.values().getOrDefault("template", SndCopy.deathFallback());
    var line = Component.text();
    var rest = template;
    while (!rest.isEmpty()) {
      var killed = rest.indexOf(KILLED);
      var killer = rest.indexOf(KILLER);
      var next = nextToken(killed, killer);
      if (next < 0) {
        line.append(Component.text(rest, NamedTextColor.YELLOW));
        break;
      }
      if (next > 0) {
        line.append(Component.text(rest.substring(0, next), NamedTextColor.YELLOW));
      }
      var isVictim = next == killed;
      var name = notice.values().getOrDefault(isVictim ? "killed" : "killer", "");
      var team = notice.values().getOrDefault(isVictim ? "killedTeam" : "killerTeam", "");
      line.append(Component.text(name.isEmpty() ? SndCopy.deathSomeone() : name, teamColor(team)));
      rest = rest.substring(next + (isVictim ? KILLED.length() : KILLER.length()));
    }
    return line.build();
  }

  private static int nextToken(int a, int b) {
    if (a < 0) {
      return b;
    }
    return b < 0 ? a : Math.min(a, b);
  }

  private static NamedTextColor teamColor(String team) {
    return Arrays.stream(TeamColor.values())
        .filter(color -> color.name().equals(team))
        .findFirst()
        .map(Scoreboards::color)
        .orElse(NamedTextColor.YELLOW);
  }

  /** The fixed wording for a refusal. */
  static String describe(MatchError error) {
    return Objects.requireNonNull(ERRORS.get(error), "every error has wording");
  }

  static String describe(MatchRestart.Refusal refusal) {
    return Objects.requireNonNull(RESTART_REFUSALS.get(refusal), "every refusal has wording");
  }

  static String describe(ActionRefusal refusal) {
    return Objects.requireNonNull(REFUSALS.get(refusal), "every refusal has wording");
  }
}
