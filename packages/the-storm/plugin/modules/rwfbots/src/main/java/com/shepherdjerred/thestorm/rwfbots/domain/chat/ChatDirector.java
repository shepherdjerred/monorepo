package com.shepherdjerred.thestorm.rwfbots.domain.chat;

import com.shepherdjerred.thestorm.rwfbots.domain.RwfbotsCopy;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.ExpandedChatLines.HumanIntent;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Lines;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Lines.Moment;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Lines.Placeholder;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Quirk;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;
import java.util.random.RandomGenerator;
import java.util.regex.Pattern;

/**
 * Decides who says what in one match, from its lobby to its end. Given a moment and the match after
 * it, it picks which bots (if any) speak and which of their lines, and when: in the lobby a greet
 * from a bot as it walks in, a reply from one bot when a human chats (a greet for a greeting, small
 * talk otherwise), now and then small talk or a jab at a rival, and one remark as the countdown
 * ends; then a greet from any bot when the match goes live, a brag from the killer or a reaction
 * from the victim, a plant or defuse line from the bomb worker, a win or loss line from any bot at
 * the end, and now and then an idle taunt from a living bot. During the round a line is dropped,
 * not saved, when the speaker is not safe, and the last living member of a team stays quiet until
 * the round ends. Lobby chat is unchanged.
 *
 * <p>Only bots in the match speak, and outside the end of the match only while alive or for {@code
 * recentDeath} after dying. Each bot waits {@code botCooldown} between lines and never repeats a
 * line within the match; all bots together keep {@code minGap} between lines and say at most {@code
 * maxLinesPerWindow} per {@code window}. A line the limit would delay by more than {@code maxDelay}
 * is dropped. Chances follow {@link Chattiness}. A bot with {@code ALWAYS_GG} always says a win or
 * loss line, preferring one that says gg. Every draw comes from the generator it was built with, so
 * a match replays the same chat from the same seed. One instance per match; not thread-safe.
 */
public final class ChatDirector {

  private static final Pattern GG = Pattern.compile("(?i)\\bgg\\b");

  private final ChatSettings settings;
  private final RandomGenerator random;
  private final Map<UUID, Instant> lastSpoke = new HashMap<>();
  private final Map<UUID, Set<String>> said = new HashMap<>();
  private final Map<UUID, Instant> diedAt = new HashMap<>();
  private final Map<UUID, UUID> lastKilledBy = new HashMap<>();
  private final ArrayDeque<Instant> spoken = new ArrayDeque<>();
  private Instant nextTaunt;
  private boolean ended;

  /** Set for the duration of {@link #on}: whether this moment is round chat, and who may say it. */
  private boolean gateRound;

  private Predicate<UUID> safeSpeaker = uuid -> true;
  private ChatScene speaking = new ChatScene(List.of());

  /** A director for a match that went live at {@code startedAt}. */
  public ChatDirector(ChatSettings settings, RandomGenerator random, Instant startedAt) {
    this.settings = settings;
    this.random = random;
    this.nextTaunt = startedAt.plus(tauntWait());
  }

  /** One bot that may speak at this moment, with what its line may name. */
  private record Candidate(
      ChatScene.Member member,
      Personality bot,
      Moment moment,
      Chattiness.Context context,
      Map<Placeholder, String> values) {}

  /** A candidate that passed its roll, with the line it drew. */
  private record Pick(Candidate candidate, String line) {}

  /** One generated line ready to schedule directly without reading from a personality pool. */
  private record DirectLine(ChatScene.Member member, Moment moment, String text) {}

  /** Context for replying to a classified human intent in lobby or live chat. */
  private record IntentReply(ChatMoment.HumanSaid said, HumanIntent intent, String humanName) {}

  /** Whether {@code text} directly mentions any bot in {@code scene} by name. */
  public static boolean mentionsAnyBot(ChatScene scene, String text) {
    for (var member : scene.members()) {
      if (member.bot().isPresent() && mentions(text, member.name())) {
        return true;
      }
    }
    return false;
  }

  /** What the bots say about {@code moment}, given the match {@code scene} after it, in order. */
  public List<Utterance> on(ChatMoment moment, ChatScene scene, Instant now) {
    return on(moment, scene, now, Speakers.ANYONE);
  }

  /** Idle proposals wait for an available speaker; team/event context still uses the full scene. */
  public List<Utterance> on(
      ChatMoment moment, ChatScene scene, Instant now, Predicate<UUID> idleSpeaker) {
    return on(moment, scene, now, new Speakers(idleSpeaker, uuid -> true));
  }

  /**
   * Who may speak now.
   *
   * @param idle whether a bot is free to propose an idle line
   * @param safe whether a bot is safe to start a round line; one that is not has that line dropped
   */
  public record Speakers(Predicate<UUID> idle, Predicate<UUID> safe) {

    /** Everyone may speak. */
    public static final Speakers ANYONE = new Speakers(uuid -> true, uuid -> true);
  }

  /**
   * As {@link #on(ChatMoment, ChatScene, Instant, Predicate)}, and {@code speakers.safe()} admits a
   * round line. A bot that fails it has that line dropped. The last living member of a team stays
   * quiet until the round ends; an opening greet, lobby chat, and win or loss lines still happen.
   */
  public List<Utterance> on(ChatMoment moment, ChatScene scene, Instant now, Speakers speakers) {
    if (ended && !allowedAfterEnd(moment)) {
      return List.of();
    }
    this.safeSpeaker = speakers.safe();
    this.speaking = scene;
    this.gateRound = gateRound(moment, scene);
    prune(now);
    return List.copyOf(dispatch(moment, scene, now, speakers.idle()));
  }

  private static boolean allowedAfterEnd(ChatMoment moment) {
    return moment instanceof ChatMoment.BondEvent event && matchEndBond(event.kind());
  }

  private static boolean matchEndBond(BondLines.Kind kind) {
    return kind == BondLines.Kind.MEMORY_FORMED || kind == BondLines.Kind.LEVEL_UP;
  }

  private static boolean gateRound(ChatMoment moment, ChatScene scene) {
    if (scene.teams().isEmpty()) {
      return false;
    }
    return switch (moment) {
      case ChatMoment.Started _,
          ChatMoment.Died _,
          ChatMoment.Planted _,
          ChatMoment.Defused _,
          ChatMoment.Idle _,
          ChatMoment.HumanSaid _,
          ChatMoment.TeammateSaved _,
          ChatMoment.MultiKill _,
          ChatMoment.FuseUrgent _ ->
          true;
      case ChatMoment.BondEvent event -> !matchEndBond(event.kind());
      case ChatMoment.Ended _,
          ChatMoment.Arrived _,
          ChatMoment.CountdownCall _,
          ChatMoment.BondReunion _ ->
          false;
    };
  }

  private List<Utterance> dispatch(
      ChatMoment moment, ChatScene scene, Instant now, Predicate<UUID> idleSpeaker) {
    return switch (moment) {
      case ChatMoment.Started _ ->
          speak(everyBot(scene, Moment.GREET, Optional.empty()), true, now);
      case ChatMoment.Died died -> onDied(died, scene, now);
      case ChatMoment.Planted planted -> onPlanted(planted, scene, now);
      case ChatMoment.Defused defused -> onDefused(defused, scene, now);
      case ChatMoment.Ended end -> onEnded(end, scene, now);
      case ChatMoment.Idle _ -> idle(scene, now, idleSpeaker);
      case ChatMoment.Arrived arrived ->
          speak(lobbyBot(required(scene, arrived.bot()), Moment.GREET), false, now);
      case ChatMoment.HumanSaid said -> humanSaid(said, scene, now);
      case ChatMoment.CountdownCall _ -> speak(lobbyBots(scene, Moment.LOBBY), false, now);
      case ChatMoment.BondReunion reunion -> bondReunion(reunion, scene, now);
      case ChatMoment.BondEvent event -> bondEvent(event, scene, now);
      case ChatMoment.TeammateSaved saved -> teammateSaved(saved, scene, now);
      case ChatMoment.MultiKill multi -> multiKill(multi, scene, now);
      case ChatMoment.FuseUrgent fuse -> fuseUrgent(fuse, scene, now);
    };
  }

  private List<Utterance> onDied(ChatMoment.Died died, ChatScene scene, Instant now) {
    diedAt.put(died.victim(), now);
    died.killer().ifPresent(killer -> lastKilledBy.put(died.victim(), killer));
    return speak(died(died, scene), false, now);
  }

  private List<Utterance> onPlanted(ChatMoment.Planted planted, ChatScene scene, Instant now) {
    return speak(
        worker(
            required(scene, planted.planter()),
            Moment.ON_PLANT,
            planted.bomb(),
            new Chattiness.Context(false, planted.nuke())),
        false,
        now);
  }

  private List<Utterance> onDefused(ChatMoment.Defused defused, ChatScene scene, Instant now) {
    return speak(
        worker(
            required(scene, defused.defuser()),
            Moment.ON_DEFUSE,
            defused.bomb(),
            Chattiness.Context.PLAIN),
        false,
        now);
  }

  private List<Utterance> onEnded(ChatMoment.Ended end, ChatScene scene, Instant now) {
    ended = true;
    if (end.winner().isEmpty()) {
      return List.of();
    }
    return speak(everyBot(scene, Moment.ON_WIN, end.winner()), true, now);
  }

  private List<Utterance> bondReunion(
      ChatMoment.BondReunion reunion, ChatScene scene, Instant now) {
    var botMember = scene.member(reunion.bot());
    if (botMember.isEmpty() || botMember.orElseThrow().bot().isEmpty()) {
      return List.of();
    }
    var member = botMember.orElseThrow();
    var bot = member.bot().orElseThrow();
    var humanName =
        scene
            .member(reunion.human())
            .map(ChatScene.Member::name)
            .orElseGet(RwfbotsCopy::chatDefaultHuman);
    var kind = reunion.sameTeam() ? BondLines.Kind.ALLY_REUNION : BondLines.Kind.ENEMY_REUNION;
    var prompt =
        new BondLines.Prompt(
            kind,
            humanName,
            reunion.mapName(),
            0,
            member.team().orElse(""),
            reunion.level(),
            reunion.memory());
    var moment =
        reunion.sameTeam() && member.team().isPresent() ? Moment.ON_LAST_ALIVE : Moment.GREET;
    return drawFresh(member.uuid(), BondLines.candidates(bot, prompt))
        .flatMap(text -> scheduleDirect(new DirectLine(member, moment, text), now))
        .map(List::of)
        .orElseGet(List::of);
  }

  private List<Utterance> bondEvent(ChatMoment.BondEvent event, ChatScene scene, Instant now) {
    var botMember = scene.member(event.bot());
    if (botMember.isEmpty() || botMember.orElseThrow().bot().isEmpty()) {
      return List.of();
    }
    var member = botMember.orElseThrow();
    var endBond = matchEndBond(event.kind());
    var deathLine = event.kind() == BondLines.Kind.RIVAL_DEATH;
    if (!endBond && !deathLine && !admittedMember(member)) {
      return List.of();
    }
    if (!endBond && !eligibleDirect(member, now, deathLine)) {
      return List.of();
    }
    var bot = member.bot().orElseThrow();
    var humanName =
        scene
            .member(event.human())
            .map(ChatScene.Member::name)
            .orElseGet(RwfbotsCopy::chatDefaultHuman);
    var prompt =
        new BondLines.Prompt(
            event.kind(),
            humanName,
            event.mapName(),
            event.count(),
            member.team().orElse(""),
            event.level(),
            event.memory());
    var moment = bondMoment(event.kind(), member.team().isPresent());
    return drawFresh(member.uuid(), BondLines.candidates(bot, prompt))
        .flatMap(text -> scheduleDirect(new DirectLine(member, moment, text), now))
        .map(List::of)
        .orElseGet(List::of);
  }

  private static Moment bondMoment(BondLines.Kind kind, boolean hasTeam) {
    return switch (kind) {
      case SHARED_HOLD, CLUTCH_SAVE_BOT_SAVED_HUMAN, CLUTCH_SAVE_HUMAN_SAVED_BOT, CO_OBJECTIVE ->
          Moment.ON_LAST_ALIVE;
      case ALLY_REUNION -> hasTeam ? Moment.ON_LAST_ALIVE : Moment.GREET;
      case ENEMY_REUNION -> Moment.GREET;
      case RIVAL_KILL -> Moment.ON_KILL;
      case RIVAL_DEATH -> Moment.ON_DEATH;
      case MEMORY_FORMED, LEVEL_UP -> Moment.ON_WIN;
    };
  }

  private List<Utterance> teammateSaved(
      ChatMoment.TeammateSaved saved, ChatScene scene, Instant now) {
    var savedMember = scene.member(saved.saved());
    var saverMember = scene.member(saved.saver());
    if (savedMember.isEmpty()
        || savedMember.orElseThrow().bot().isEmpty()
        || saverMember.isEmpty()) {
      return List.of();
    }
    var member = savedMember.orElseThrow();
    if (!admittedMember(member) || !eligibleDirect(member, now, false)) {
      return List.of();
    }
    var bot = member.bot().orElseThrow();
    var saverName = saverMember.orElseThrow().name();
    return drawFresh(member.uuid(), ExpandedChatLines.teammateSavedCandidates(bot, saverName))
        .flatMap(text -> scheduleDirect(new DirectLine(member, Moment.ON_LAST_ALIVE, text), now))
        .map(List::of)
        .orElseGet(List::of);
  }

  private List<Utterance> multiKill(ChatMoment.MultiKill multi, ChatScene scene, Instant now) {
    var killerMember = scene.member(multi.killer());
    if (killerMember.isEmpty() || killerMember.orElseThrow().team().isEmpty()) {
      return List.of();
    }
    var killer = killerMember.orElseThrow();
    var team = killer.team().orElseThrow();
    var candidates =
        scene.members().stream()
            .filter(member -> !member.uuid().equals(killer.uuid()))
            .filter(member -> member.bot().isPresent() && member.alive())
            .filter(member -> member.team().filter(team::equals).isPresent())
            .filter(this::admittedMember)
            .filter(member -> eligibleDirect(member, now, false))
            .toList();
    if (candidates.isEmpty()) {
      return List.of();
    }
    var speaker = candidates.get(random.nextInt(candidates.size()));
    var bot = speaker.bot().orElseThrow();
    var moment = multi.streak() >= 5 ? Moment.ON_KILL : Moment.ON_LAST_ALIVE;
    return drawFresh(
            speaker.uuid(),
            ExpandedChatLines.multiKillCandidates(bot, killer.name(), multi.streak()))
        .flatMap(text -> scheduleDirect(new DirectLine(speaker, moment, text), now))
        .map(List::of)
        .orElseGet(List::of);
  }

  private List<Utterance> fuseUrgent(ChatMoment.FuseUrgent fuse, ChatScene scene, Instant now) {
    var candidates =
        scene.members().stream()
            .filter(member -> member.bot().isPresent() && member.alive())
            .filter(
                member -> member.team().filter(team -> teamMatches(team, fuse.team())).isPresent())
            .filter(this::admittedMember)
            .filter(member -> eligibleDirect(member, now, false))
            .toList();
    if (candidates.isEmpty()) {
      return List.of();
    }
    var speaker = candidates.get(random.nextInt(candidates.size()));
    var bot = speaker.bot().orElseThrow();
    return drawFresh(
            speaker.uuid(),
            ExpandedChatLines.fuseUrgentCandidates(bot, fuse.bomb(), fuse.secondsLeft()))
        .flatMap(text -> scheduleDirect(new DirectLine(speaker, Moment.ON_LAST_ALIVE, text), now))
        .map(List::of)
        .orElseGet(List::of);
  }

  private static boolean teamMatches(String displayTeam, String target) {
    var normalizedDisplay = displayTeam.toLowerCase(Locale.ROOT);
    var normalizedTarget = target.toLowerCase(Locale.ROOT);
    return normalizedDisplay.equals(normalizedTarget)
        || normalizedDisplay.equals(normalizedTarget + " team");
  }

  private List<Utterance> humanSaid(ChatMoment.HumanSaid said, ChatScene scene, Instant now) {
    var mentioned = mentionedBots(said, scene);
    if (!mentioned.isEmpty()) {
      return replyToMention(said, mentioned, scene, now);
    }
    var inLobby = scene.teams().isEmpty();
    var intent = ExpandedChatLines.classify(said.text(), false);
    if (intent == HumanIntent.GREETING && inLobby) {
      return speak(replies(scene, said.human(), Moment.GREET), false, now);
    }
    if (intent == HumanIntent.OTHER) {
      return inLobby ? speak(replies(scene, said.human(), Moment.LOBBY), false, now) : List.of();
    }
    var humanName =
        scene
            .member(said.human())
            .map(ChatScene.Member::name)
            .orElseGet(RwfbotsCopy::chatDefaultHuman);
    return replyToIntent(new IntentReply(said, intent, humanName), scene, now);
  }

  private List<ChatScene.Member> mentionedBots(ChatMoment.HumanSaid said, ChatScene scene) {
    var humanTeam = scene.member(said.human()).flatMap(ChatScene.Member::team);
    return scene.members().stream()
        .filter(member -> !member.uuid().equals(said.human()))
        .filter(member -> member.bot().isPresent())
        .filter(
            member -> !said.teamChannel() || humanTeam.isEmpty() || member.team().equals(humanTeam))
        .filter(member -> mentions(said.text(), member.name()))
        .toList();
  }

  private List<Utterance> replyToMention(
      ChatMoment.HumanSaid said, List<ChatScene.Member> mentioned, ChatScene scene, Instant now) {
    var inLobby = scene.teams().isEmpty();
    var eligible =
        mentioned.stream()
            .filter(member -> inLobby || member.alive())
            .filter(this::admittedMember)
            .toList();
    if (eligible.isEmpty()) {
      return List.of();
    }
    var speaker = pickBot(eligible, said.bondedBots());
    var bot = speaker.bot().orElseThrow();
    var humanName =
        scene
            .member(said.human())
            .map(ChatScene.Member::name)
            .orElseGet(RwfbotsCopy::chatDefaultHuman);
    var bonded = said.bondedBots().contains(speaker.uuid());
    var context = new ExpandedChatLines.ReplyContext(HumanIntent.DIRECT_MENTION, humanName, bonded);
    var moment =
        said.teamChannel() && speaker.team().isPresent() ? Moment.ON_LAST_ALIVE : Moment.GREET;
    return drawFresh(speaker.uuid(), ExpandedChatLines.replyCandidates(bot, context))
        .flatMap(text -> scheduleDirect(new DirectLine(speaker, moment, text), now))
        .map(List::of)
        .orElseGet(List::of);
  }

  private List<Utterance> replyToIntent(IntentReply reply, ChatScene scene, Instant now) {
    var said = reply.said();
    var inLobby = scene.teams().isEmpty();
    var humanTeam = scene.member(said.human()).flatMap(ChatScene.Member::team);
    var eligible =
        scene.members().stream()
            .filter(member -> !member.uuid().equals(said.human()))
            .filter(member -> member.bot().isPresent())
            .filter(member ->
                inLobby
                    || !said.teamChannel()
                    || humanTeam.isEmpty()
                    || member.team().equals(humanTeam))
            .filter(this::admittedMember)
            .filter(member -> eligibleDirect(member, now, false))
            .toList();
    if (eligible.isEmpty()) {
      return List.of();
    }
    var speaker = pickBot(eligible, said.bondedBots());
    var bot = speaker.bot().orElseThrow();
    var bonded = said.bondedBots().contains(speaker.uuid());
    var context = new ExpandedChatLines.ReplyContext(reply.intent(), reply.humanName(), bonded);
    var moment =
        said.teamChannel() && speaker.team().isPresent()
            ? Moment.ON_LAST_ALIVE
            : reply.intent() == HumanIntent.GREETING ? Moment.GREET : Moment.LOBBY;
    return drawFresh(speaker.uuid(), ExpandedChatLines.replyCandidates(bot, context))
        .flatMap(text -> scheduleDirect(new DirectLine(speaker, moment, text), now))
        .map(List::of)
        .orElseGet(List::of);
  }

  private ChatScene.Member pickBot(List<ChatScene.Member> candidates, Set<UUID> preferred) {
    if (!preferred.isEmpty()) {
      var bonded = candidates.stream().filter(member -> preferred.contains(member.uuid())).toList();
      if (!bonded.isEmpty()) {
        return bonded.get(random.nextInt(bonded.size()));
      }
    }
    return candidates.get(random.nextInt(candidates.size()));
  }

  private boolean admittedMember(ChatScene.Member member) {
    if (!gateRound) {
      return true;
    }
    if (lastOfTeam(member)) {
      return false;
    }
    return safeSpeaker.test(member.uuid());
  }

  private boolean eligibleDirect(ChatScene.Member member, Instant now, boolean allowDead) {
    if (!allowDead && member.team().isPresent() && !member.alive()) {
      var died = diedAt.get(member.uuid());
      if (died == null || now.isAfter(died.plus(settings.recentDeath()))) {
        return false;
      }
    }
    var last = lastSpoke.get(member.uuid());
    return last == null || !now.isBefore(last.plus(settings.botCooldown()));
  }

  private Optional<String> drawFresh(UUID speaker, List<String> candidates) {
    var used = said.getOrDefault(speaker, Set.of());
    var open = candidates.stream().filter(line -> !used.contains(line)).toList();
    if (open.isEmpty()) {
      return Optional.empty();
    }
    return Optional.of(open.get(random.nextInt(open.size())));
  }

  private static boolean mentions(String text, String name) {
    if (text.isBlank() || name.isBlank()) {
      return false;
    }
    return Pattern.compile("(?i)(?<![A-Za-z0-9_])" + Pattern.quote(name) + "(?![A-Za-z0-9_])")
        .matcher(text)
        .find();
  }

  private List<Utterance> idle(ChatScene scene, Instant now, Predicate<UUID> idleSpeaker) {
    if (now.isBefore(nextTaunt)) return List.of();
    var candidates =
        (scene.teams().isEmpty() ? lobbyTalk(scene) : taunters(scene))
            .stream()
                .filter(candidate -> idleSpeaker.test(candidate.member().uuid()))
                .filter(this::admitted)
                .filter(candidate -> eligible(candidate, now))
                .toList();
    if (candidates.isEmpty()) return List.of();
    nextTaunt = now.plus(tauntWait());
    return speak(candidates, false, now);
  }

  /** Every bot on a team; at the end each says a win line if its team won, else a loss line. */
  private List<Candidate> everyBot(ChatScene scene, Moment moment, Optional<String> winner) {
    var candidates = new ArrayList<Candidate>();
    for (var member : scene.members()) {
      if (member.bot().isEmpty() || member.team().isEmpty()) {
        continue;
      }
      var team = member.team().orElseThrow();
      var actual =
          moment == Moment.ON_WIN && !winner.orElseThrow().equals(team) ? Moment.ON_LOSS : moment;
      candidates.add(
          new Candidate(
              member,
              member.bot().orElseThrow(),
              actual,
              Chattiness.Context.PLAIN,
              Map.of(Placeholder.TEAM, team)));
    }
    return candidates;
  }

  private List<Candidate> died(ChatMoment.Died died, ChatScene scene) {
    var victim = required(scene, died.victim());
    var killer = died.killer().map(uuid -> required(scene, uuid));
    var candidates = new ArrayList<Candidate>();
    if (killer.isPresent()) {
      var by = killer.orElseThrow();
      if (by.bot().isPresent() && by.team().isPresent()) {
        var bot = by.bot().orElseThrow();
        var aimed =
            rival(bot, victim)
                || (bot.quirks().contains(Quirk.HOLDS_GRUDGES)
                    && victim.uuid().equals(lastKilledBy.get(by.uuid())));
        candidates.add(
            new Candidate(
                by,
                bot,
                Moment.ON_KILL,
                new Chattiness.Context(aimed, false),
                Map.of(
                    Placeholder.VICTIM, victim.name(), Placeholder.TEAM, by.team().orElseThrow())));
      }
    }
    if (victim.bot().isPresent() && victim.team().isPresent()) {
      var bot = victim.bot().orElseThrow();
      var values = new EnumMap<Placeholder, String>(Placeholder.class);
      values.put(Placeholder.TEAM, victim.team().orElseThrow());
      killer.ifPresent(by -> values.put(Placeholder.KILLER, by.name()));
      var aimed = killer.filter(by -> rival(bot, by)).isPresent();
      candidates.add(
          new Candidate(
              victim, bot, Moment.ON_DEATH, new Chattiness.Context(aimed, false), values));
    }
    return candidates;
  }

  private static List<Candidate> worker(
      ChatScene.Member member, Moment moment, String bomb, Chattiness.Context context) {
    if (member.bot().isEmpty() || member.team().isEmpty()) {
      return List.of();
    }
    return List.of(
        new Candidate(
            member,
            member.bot().orElseThrow(),
            moment,
            context,
            Map.of(Placeholder.BOMB, bomb, Placeholder.TEAM, member.team().orElseThrow())));
  }

  private List<Candidate> taunters(ChatScene scene) {
    var candidates = new ArrayList<Candidate>();
    for (var member : scene.members()) {
      if (!member.alive() || member.bot().isEmpty() || member.team().isEmpty()) {
        continue;
      }
      var bot = member.bot().orElseThrow();
      var team = member.team().orElseThrow();
      var aimed =
          scene.members().stream()
              .anyMatch(other ->
                  other.alive()
                      && other.team().filter(t -> !t.equals(team)).isPresent()
                      && rival(bot, other));
      candidates.add(
          new Candidate(
              member,
              bot,
              Moment.TAUNT,
              new Chattiness.Context(aimed, false),
              Map.of(Placeholder.TEAM, team)));
    }
    return candidates;
  }

  /**
   * A round line is said only when {@code safeSpeaker} allows it, and never by the last living
   * member of a team. An opening greet is the exception to that silence. Anything the gate refuses
   * is dropped.
   */
  private boolean admitted(Candidate candidate) {
    if (!gateRound) return true;
    if (candidate.moment() != Moment.GREET && lastOfTeam(candidate.member())) return false;
    return safeSpeaker.test(candidate.member().uuid());
  }

  /** Whether {@code member} is alive and the only living member of its team. */
  private boolean lastOfTeam(ChatScene.Member member) {
    var team = member.team();
    if (!member.alive() || team.isEmpty()) return false;
    return speaking.alive(team.orElseThrow()).size() <= 1;
  }

  /** A greeting is answered in kind: hi, hey, hello, yo, sup, o/ and their stretched spellings. */
  static final Pattern GREETING =
      Pattern.compile("(?i)^\\W*(h+i+|h+e+y+|hel+o+|y+o+|sup|hiya|heya|howdy)\\b.*|^\\W*o/.*");

  /** {@code member}, a bot, saying a line from {@code moment}'s pool before teams exist. */
  private static List<Candidate> lobbyBot(ChatScene.Member member, Moment moment) {
    if (member.bot().isEmpty()) {
      return List.of();
    }
    return List.of(
        new Candidate(
            member, member.bot().orElseThrow(), moment, Chattiness.Context.PLAIN, Map.of()));
  }

  /** Every bot in the lobby, for {@code moment}'s pool. */
  private static List<Candidate> lobbyBots(ChatScene scene, Moment moment) {
    var candidates = new ArrayList<Candidate>();
    for (var member : scene.members()) {
      candidates.addAll(lobbyBot(member, moment));
    }
    return candidates;
  }

  /** One bot answers a human from {@code moment}'s pool in the lobby. */
  private static List<Candidate> replies(ChatScene scene, UUID human, Moment moment) {
    return lobbyBots(scene, moment).stream()
        .filter(candidate -> !candidate.member().uuid().equals(human))
        .toList();
  }

  /** Lobby small talk, or a jab at a rival who is in the lobby too. */
  private static List<Candidate> lobbyTalk(ChatScene scene) {
    var candidates = new ArrayList<Candidate>();
    for (var member : scene.members()) {
      if (member.bot().isEmpty()) {
        continue;
      }
      var bot = member.bot().orElseThrow();
      var aimed = scene.members().stream().anyMatch(other -> rival(bot, other));
      candidates.add(
          new Candidate(
              member,
              bot,
              aimed ? Moment.TAUNT : Moment.LOBBY,
              new Chattiness.Context(aimed, false),
              Map.of()));
    }
    return candidates;
  }

  private static boolean rival(Personality bot, ChatScene.Member other) {
    return other.personalityId().filter(bot.rivals()::contains).isPresent();
  }

  private static ChatScene.Member required(ChatScene scene, UUID uuid) {
    return scene
        .member(uuid)
        .orElseThrow(() -> new IllegalArgumentException("not in the match: " + uuid));
  }

  /**
   * Rolls every candidate that may speak, in order; {@code all} keeps every bot that passes, else
   * one of them at random. Each keeper gets a line and a time under the rate limit.
   */
  private List<Utterance> speak(List<Candidate> candidates, boolean all, Instant now) {
    var passed = new ArrayList<Pick>();
    for (var candidate : candidates) {
      if (!admitted(candidate) || !eligible(candidate, now)) {
        continue;
      }
      var open = pickable(candidate);
      if (open.isEmpty()) {
        continue;
      }
      var always = Chattiness.alwaysSpeaks(candidate.bot(), candidate.moment());
      if (!always
          && random.nextDouble()
              >= Chattiness.chance(
                  settings, candidate.bot(), candidate.moment(), candidate.context())) {
        continue;
      }
      passed.add(new Pick(candidate, open.get(random.nextInt(open.size()))));
    }
    if (passed.isEmpty()) {
      return List.of();
    }
    var speakers = all ? passed : List.of(passed.get(random.nextInt(passed.size())));
    var utterances = new ArrayList<Utterance>();
    for (var speaker : speakers) {
      schedule(speaker.candidate(), speaker.line(), now).ifPresent(utterances::add);
    }
    return utterances;
  }

  private boolean eligible(Candidate candidate, Instant now) {
    var member = candidate.member();
    var always = Chattiness.alwaysSpeaks(candidate.bot(), candidate.moment());
    var atEnd = candidate.moment() == Moment.ON_WIN || candidate.moment() == Moment.ON_LOSS;
    // Before the match nobody has a team and nobody is fighting yet, so nobody is dead either.
    if (!atEnd && member.team().isPresent() && !member.alive()) {
      var died = diedAt.get(member.uuid());
      if (died == null || now.isAfter(died.plus(settings.recentDeath()))) {
        return false;
      }
    }
    var last = lastSpoke.get(member.uuid());
    return always || last == null || !now.isBefore(last.plus(settings.botCooldown()));
  }

  /** The lines this bot has not said this match and can fill in; ALWAYS_GG narrows to gg lines. */
  private List<String> pickable(Candidate candidate) {
    var used = said.getOrDefault(candidate.member().uuid(), Set.of());
    var open =
        candidate.bot().lines().pool(candidate.moment()).stream()
            .filter(line -> !used.contains(line))
            .filter(line -> candidate.values().keySet().containsAll(Lines.placeholdersOf(line)))
            .toList();
    if (Chattiness.alwaysSpeaks(candidate.bot(), candidate.moment())) {
      var gg = open.stream().filter(line -> GG.matcher(line).find()).toList();
      if (!gg.isEmpty()) {
        return gg;
      }
    }
    return open;
  }

  /** Times the line under the global limit and commits it, or drops it when it would be stale. */
  private Optional<Utterance> schedule(Candidate candidate, String template, Instant now) {
    var slot = reserveSlot(now);
    if (slot.isEmpty()) {
      return Optional.empty();
    }
    var at = slot.orElseThrow();
    var member = candidate.member();
    spoken.addLast(at);
    lastSpoke.put(member.uuid(), at);
    said.computeIfAbsent(member.uuid(), uuid -> new HashSet<>()).add(template);
    return Optional.of(
        new Utterance(
            member.uuid(),
            member.name(),
            member.team(),
            candidate.moment(),
            template,
            fill(template, candidate.values()),
            at));
  }

  /** Times a generated line under the global limit and records it so it never repeats. */
  private Optional<Utterance> scheduleDirect(DirectLine line, Instant now) {
    var slot = reserveSlot(now);
    if (slot.isEmpty()) {
      return Optional.empty();
    }
    var at = slot.orElseThrow();
    var member = line.member();
    spoken.addLast(at);
    lastSpoke.put(member.uuid(), at);
    said.computeIfAbsent(member.uuid(), uuid -> new HashSet<>()).add(line.text());
    return Optional.of(
        new Utterance(
            member.uuid(),
            member.name(),
            member.team(),
            line.moment(),
            line.text(),
            line.text(),
            at));
  }

  private Optional<Instant> reserveSlot(Instant now) {
    var at = now.plus(reaction());
    var previous = spoken.peekLast();
    if (previous != null && at.isBefore(previous.plus(settings.minGap()))) {
      at = previous.plus(settings.minGap());
    }
    // Every earlier line comes before this one, so the window ending here has room once the
    // maxLinesPerWindow-th latest line has left it.
    var max = settings.maxLinesPerWindow();
    if (spoken.size() >= max) {
      var freed = new ArrayList<>(spoken).get(spoken.size() - max).plus(settings.window());
      if (at.isBefore(freed)) {
        at = freed;
      }
    }
    if (at.isAfter(now.plus(settings.maxDelay()))) {
      return Optional.empty();
    }
    return Optional.of(at);
  }

  /** {@code template} with each placeholder replaced by its value. */
  static String fill(String template, Map<Placeholder, String> values) {
    var text = template;
    for (var placeholder : Lines.placeholdersOf(template)) {
      var value = values.get(placeholder);
      if (value == null) {
        throw new IllegalArgumentException(
            "no value for {" + placeholder.key() + "} in: '" + template + "'");
      }
      text = text.replace("{" + placeholder.key() + "}", value);
    }
    return text;
  }

  private Duration reaction() {
    var min = settings.reactionMin().toMillis();
    var max = settings.reactionMax().toMillis();
    return Duration.ofMillis(min == max ? min : random.nextLong(min, max + 1));
  }

  private Duration tauntWait() {
    return Duration.ofMillis(
        Math.round(settings.tauntEvery().toMillis() * (0.5 + random.nextDouble())));
  }

  /** Forgets say times that no longer count against any window. */
  private void prune(Instant now) {
    var horizon = now.minus(settings.window());
    while (!spoken.isEmpty() && !spoken.peekFirst().isAfter(horizon) && spoken.size() > 1) {
      spoken.removeFirst();
    }
  }
}
