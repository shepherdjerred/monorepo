package com.shepherdjerred.thestorm.rwfbots.domain.chat;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.rwfbots.domain.Fixtures;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondLevel;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondMemory;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.BondLines.ToneStyle;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.ExpandedChatLines.HumanIntent;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.ExpandedChatLines.ReplyContext;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Voice;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/** Deterministic voice-styled bond chat, intent classification, and expanded director reactions. */
final class BondLinesAndExpandedChatTest {

  private static final Instant T0 = Instant.parse("2026-10-04T12:00:00Z");
  private static final String RED = "Red Team";
  private static final String BLUE = "Blue Team";

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID BOT_A = new UUID(0, 11);
  private static final UUID BOT_B = new UUID(0, 12);
  private static final UUID BOT_C = new UUID(0, 21);

  private static Personality withVoice(String id, List<String> tags, String style) {
    var base = Fixtures.personality(id, id.replace('-', '_'), 0.5);
    return new Personality(
        base.id(),
        base.name(),
        base.skinValue(),
        base.skinSignature(),
        base.skill(),
        base.archetype(),
        base.leverOffsets(),
        base.kits(),
        base.roles(),
        base.style(),
        new Voice(tags, Voice.Verbosity.NORMAL, style),
        base.lines(),
        base.quirks(),
        base.rivals(),
        base.bio(),
        base.batch(),
        base.retired());
  }

  private static Personality botFor(ToneStyle tone) {
    return switch (tone) {
      case HYPE -> withVoice("hype-bot", List.of("hype"), "energetic callouts");
      case TERSE -> withVoice("terse-bot", List.of("terse"), "few words");
      case WARM -> withVoice("warm-bot", List.of("warm"), "friendly and reassuring");
      case COCKY -> withVoice("cocky-bot", List.of("cocky"), "smug banter");
      case PLAIN -> withVoice("plain-bot", List.of("dry"), "plain");
    };
  }

  private static BondMemory memory(BondMemory.Kind kind, String mapId, int detailCount) {
    return new BondMemory(
        BondMemory.idFor(ALICE, "warm-bot", kind, mapId),
        ALICE,
        "warm-bot",
        kind,
        BondMemory.salienceOf(kind, detailCount, "BOMB"),
        mapId,
        detailCount,
        "BOMB",
        T0);
  }

  @Test
  void classifiesAllFiveToneStylesAndFormatsMapsAndLowercaseAndHype() {
    for (var style : ToneStyle.values()) {
      assertThat(BondLines.toneStyle(botFor(style))).isEqualTo(style);
    }

    assertThat(BondLines.formatMapName("the-harshest-harvest")).isEqualTo("The Harshest Harvest");
    assertThat(BondLines.formatMapName("castle")).isEqualTo("Castle");
    assertThat(BondLines.formatMapName("red_fortress")).isEqualTo("Red Fortress");

    var lowercaseWarm = withVoice("lower-bot", List.of("warm"), "all lowercase, friendly");
    var prompt =
        new BondLines.Prompt(
            BondLines.Kind.ALLY_REUNION,
            "Alice",
            "the-harshest-harvest",
            4,
            RED,
            BondLevel.SQUADMATE,
            Optional.of(memory(BondMemory.Kind.LAST_STAND, "the-harshest-harvest", 7)));
    var lowerLine = BondLines.line(lowercaseWarm, prompt, new SplittableRandom(1));
    assertThat(lowerLine)
        .isEqualTo(lowerLine.toLowerCase(Locale.ROOT))
        .contains("alice")
        .contains("the harshest harvest")
        .contains("7")
        .doesNotContain("{", "}");

    var hypeBot = botFor(ToneStyle.HYPE);
    for (var seed = 0; seed < 20; seed++) {
      var hypeLine = BondLines.line(hypeBot, prompt, new SplittableRandom(seed));
      assertThat(hypeLine).matches(".*[!?.]$");
      assertThat(hypeLine).contains("The Harshest Harvest");
    }
  }

  @ParameterizedTest
  @EnumSource(BondLines.Kind.class)
  void everyBondKindRendersCleanlyAcrossAllFiveToneStyles(BondLines.Kind kind) {
    var prompt =
        new BondLines.Prompt(
            kind,
            "Alice",
            "the-harshest-harvest",
            7,
            RED,
            BondLevel.BATTLE_BUDDY,
            Optional.empty());
    for (var style : ToneStyle.values()) {
      var speaker = botFor(style);
      var first = BondLines.line(speaker, prompt, new SplittableRandom(42));
      var replay = BondLines.line(speaker, prompt, new SplittableRandom(42));
      assertThat(replay).isEqualTo(first);
      for (var seed = 0; seed < 15; seed++) {
        var line = BondLines.line(speaker, prompt, new SplittableRandom(seed));
        assertThat(line)
            .as("%s / %s", kind, style)
            .isNotBlank()
            .contains("Alice")
            .doesNotContain("{", "}");
      }
    }
  }

  @ParameterizedTest
  @EnumSource(BondMemory.Kind.class)
  void allyReunionWithMemoryTailorsToEveryMemoryKindWithoutUnreplacedTokens(
      BondMemory.Kind memoryKind) {
    var mem = memory(memoryKind, "the-harshest-harvest", 7);
    var prompt =
        new BondLines.Prompt(
            BondLines.Kind.ALLY_REUNION,
            "Alice",
            "castle",
            0,
            RED,
            BondLevel.SWORN_SHIELD,
            Optional.of(mem));
    for (var style : ToneStyle.values()) {
      var speaker = botFor(style);
      for (var seed = 0; seed < 15; seed++) {
        var line = BondLines.line(speaker, prompt, new SplittableRandom(seed));
        assertThat(line)
            .as("%s / %s", memoryKind, style)
            .isNotBlank()
            .contains("Alice")
            .contains("The Harshest Harvest")
            .doesNotContain("{", "}");
        if (memoryKind == BondMemory.Kind.LAST_STAND) {
          assertThat(line).contains("7");
        }
      }
    }
  }

  @Test
  void classifiesAllHumanIntentsAndRendersRepliesWithoutPlaceholders() {
    assertThat(ExpandedChatLines.classify("anything at all", true))
        .isEqualTo(HumanIntent.DIRECT_MENTION);
    assertThat(ExpandedChatLines.classify("hey everyone!", false)).isEqualTo(HumanIntent.GREETING);
    assertThat(ExpandedChatLines.classify("glhf", false)).isEqualTo(HumanIntent.GOOD_LUCK);
    assertThat(ExpandedChatLines.classify("good luck all", false)).isEqualTo(HumanIntent.GOOD_LUCK);
    assertThat(ExpandedChatLines.classify("gg wp", false)).isEqualTo(HumanIntent.GOOD_GAME);
    assertThat(ExpandedChatLines.classify("nice shot!", false)).isEqualTo(HumanIntent.COMPLIMENT);
    assertThat(ExpandedChatLines.classify("nice", false)).isEqualTo(HumanIntent.COMPLIMENT);
    assertThat(ExpandedChatLines.classify("kit?", false)).isEqualTo(HumanIntent.KIT_QUESTION);
    assertThat(ExpandedChatLines.classify("what kit is best?", false))
        .isEqualTo(HumanIntent.KIT_QUESTION);
    assertThat(ExpandedChatLines.classify("nuke?", false)).isEqualTo(HumanIntent.PLAN_QUESTION);
    assertThat(ExpandedChatLines.classify("what's the plan?", false))
        .isEqualTo(HumanIntent.PLAN_QUESTION);
    assertThat(ExpandedChatLines.classify("cover me", false)).isEqualTo(HumanIntent.CALL_FOR_HELP);
    assertThat(ExpandedChatLines.classify("need backup!", false))
        .isEqualTo(HumanIntent.CALL_FOR_HELP);
    assertThat(ExpandedChatLines.classify("cool map today", false)).isEqualTo(HumanIntent.OTHER);

    for (var style : ToneStyle.values()) {
      var speaker = botFor(style);
      for (var intent : HumanIntent.values()) {
        for (var bonded : List.of(false, true)) {
          var reply =
              ExpandedChatLines.reply(
                  speaker, new ReplyContext(intent, "Alice", bonded), new SplittableRandom(7));
          assertThat(reply)
              .as("%s / %s / bonded=%s", style, intent, bonded)
              .isNotBlank()
              .doesNotContain("{", "}");
        }
      }
      assertThat(ExpandedChatLines.teammateSaved(speaker, "Alice", new SplittableRandom(3)))
          .contains("Alice")
          .doesNotContain("{", "}");
      assertThat(ExpandedChatLines.multiKill(speaker, "Alice", 3, new SplittableRandom(3)))
          .contains("Alice")
          .contains("3")
          .doesNotContain("{", "}");
      assertThat(ExpandedChatLines.multiKill(speaker, "Alice", 5, new SplittableRandom(3)))
          .contains("Alice")
          .contains("5")
          .doesNotContain("{", "}");
      assertThat(
              ExpandedChatLines.fuseUrgent(speaker, "Red Team's bomb", 12, new SplittableRandom(3)))
          .contains("Red Team's bomb")
          .contains("12")
          .doesNotContain("{", "}");
    }
  }

  @Test
  void directorHandlesBondReunionsForAlliesEnemiesAndLobbyWithoutRepeating() {
    var warmBot = botFor(ToneStyle.WARM);
    var liveScene =
        new ChatScene(
            List.of(
                ChatDirectorTest.human(ALICE, "Alice", RED),
                ChatDirectorTest.member(BOT_A, "Warm_Bot", warmBot, RED),
                ChatDirectorTest.member(BOT_B, "Other_Red", botFor(ToneStyle.PLAIN), RED),
                ChatDirectorTest.member(BOT_C, "Blue_Bot", botFor(ToneStyle.COCKY), BLUE),
                ChatDirectorTest.member(
                    UUID.fromString("00000000-0000-0000-0000-000000000005"),
                    "Other_Blue",
                    botFor(ToneStyle.TERSE),
                    BLUE)));
    var director = ChatDirectorTest.director(ChatDirectorTest.settings(1), 10);
    var mem = Optional.of(memory(BondMemory.Kind.CLUTCH_SAVE, "the-harshest-harvest", 3));

    var allyLive =
        director.on(
            new ChatMoment.BondReunion(
                BOT_A, ALICE, true, "the-harshest-harvest", BondLevel.BATTLE_BUDDY, mem),
            liveScene,
            T0);
    assertThat(allyLive)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.speaker()).isEqualTo(BOT_A);
          assertThat(line.teamOnly()).isTrue();
          assertThat(line.text()).contains("Alice").contains("The Harshest Harvest");
        });

    var enemyLive =
        director.on(
            new ChatMoment.BondReunion(
                BOT_C, ALICE, false, "the-harshest-harvest", BondLevel.SQUADMATE, Optional.empty()),
            liveScene,
            T0.plusSeconds(2));
    assertThat(enemyLive)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.speaker()).isEqualTo(BOT_C);
          assertThat(line.teamOnly()).isFalse();
          assertThat(line.text()).contains("Alice").contains("The Harshest Harvest");
        });

    var lobbyScene =
        new ChatScene(
            List.of(
                new ChatScene.Member(ALICE, "Alice", Optional.empty(), Optional.empty(), false),
                new ChatScene.Member(
                    BOT_A, "Warm_Bot", Optional.of(warmBot), Optional.empty(), false)));
    var lobbyDirector = ChatDirectorTest.director(ChatDirectorTest.settings(1), 11);
    var seen = new HashSet<String>();
    for (var i = 0; i < 3; i++) {
      var lines =
          lobbyDirector.on(
              new ChatMoment.BondReunion(
                  BOT_A, ALICE, true, "castle", BondLevel.FAMILIAR, Optional.empty()),
              lobbyScene,
              T0.plusSeconds(i * 5L));
      assertThat(lines).singleElement().satisfies(line -> assertThat(line.teamOnly()).isFalse());
      assertThat(seen.add(lines.getFirst().text()))
          .as("reunion lines never repeat within a match")
          .isTrue();
    }
  }

  @Test
  void directorRoutesBondEventsAndAllowsMatchEndCelebrationsAfterEnded() {
    var warmBot = botFor(ToneStyle.WARM);
    var scene =
        new ChatScene(
            List.of(
                ChatDirectorTest.human(ALICE, "Alice", RED),
                ChatDirectorTest.member(BOT_A, "Warm_Bot", warmBot, RED),
                ChatDirectorTest.member(BOT_B, "Other_Red", botFor(ToneStyle.PLAIN), RED),
                ChatDirectorTest.member(BOT_C, "Blue_Bot", botFor(ToneStyle.COCKY), BLUE),
                ChatDirectorTest.member(
                    UUID.fromString("00000000-0000-0000-0000-000000000005"),
                    "Other_Blue",
                    botFor(ToneStyle.TERSE),
                    BLUE)));
    var director =
        ChatDirectorTest.director(ChatDirectorTest.quickCooldown(ChatDirectorTest.settings(1)), 20);

    // Unsafe speaker drops combat bond event.
    assertThat(
            director.on(
                new ChatMoment.BondEvent(
                    BOT_A,
                    ALICE,
                    BondLines.Kind.SHARED_HOLD,
                    4,
                    "castle",
                    BondLevel.SQUADMATE,
                    Optional.empty()),
                scene,
                T0,
                new ChatDirector.Speakers(uuid -> true, uuid -> false)))
        .isEmpty();

    var hold =
        director.on(
            new ChatMoment.BondEvent(
                BOT_A,
                ALICE,
                BondLines.Kind.SHARED_HOLD,
                4,
                "castle",
                BondLevel.SQUADMATE,
                Optional.empty()),
            scene,
            T0.plusSeconds(5));
    assertThat(hold)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.teamOnly()).isTrue();
          assertThat(line.text()).contains("4").contains("Alice");
        });

    var rivalKill =
        director.on(
            new ChatMoment.BondEvent(
                BOT_C,
                ALICE,
                BondLines.Kind.RIVAL_KILL,
                1,
                "castle",
                BondLevel.SQUADMATE,
                Optional.empty()),
            scene,
            T0.plusSeconds(10));
    assertThat(rivalKill)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.teamOnly()).isFalse();
          assertThat(line.text()).contains("Alice");
        });

    // End the match, then verify LEVEL_UP and MEMORY_FORMED still deliver in Global even if dead.
    director.on(new ChatMoment.Ended(Optional.of(RED)), scene, T0.plusSeconds(20));
    var deadScene =
        new ChatScene(
            List.of(
                ChatDirectorTest.human(ALICE, "Alice", RED),
                ChatDirectorTest.dead(ChatDirectorTest.member(BOT_A, "Warm_Bot", warmBot, RED))));
    var levelUp =
        director.on(
            new ChatMoment.BondEvent(
                BOT_A,
                ALICE,
                BondLines.Kind.LEVEL_UP,
                0,
                "castle",
                BondLevel.SWORN_SHIELD,
                Optional.empty()),
            deadScene,
            T0.plusSeconds(25));
    assertThat(levelUp)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.teamOnly()).isFalse();
          assertThat(line.text()).contains("Alice").contains("Sworn Shield");
        });

    var memoryFormed =
        director.on(
            new ChatMoment.BondEvent(
                BOT_A,
                ALICE,
                BondLines.Kind.MEMORY_FORMED,
                7,
                "the-harshest-harvest",
                BondLevel.SWORN_SHIELD,
                Optional.of(memory(BondMemory.Kind.LAST_STAND, "the-harshest-harvest", 7))),
            deadScene,
            T0.plusSeconds(30));
    assertThat(memoryFormed)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.teamOnly()).isFalse();
          assertThat(line.text()).contains("Alice").contains("The Harshest Harvest");
        });
  }

  @Test
  void directorHandlesTeammateSavedMultiKillAndFuseUrgent() {
    var scene =
        new ChatScene(
            List.of(
                ChatDirectorTest.human(ALICE, "Alice", RED),
                ChatDirectorTest.member(BOT_A, "Hype_Bot", botFor(ToneStyle.HYPE), RED),
                ChatDirectorTest.member(BOT_B, "Terse_Bot", botFor(ToneStyle.TERSE), RED),
                ChatDirectorTest.member(BOT_C, "Blue_Bot", botFor(ToneStyle.PLAIN), BLUE),
                ChatDirectorTest.human(BOB, "Bob", BLUE)));
    var director =
        ChatDirectorTest.director(ChatDirectorTest.quickCooldown(ChatDirectorTest.settings(1)), 30);

    var saved = director.on(new ChatMoment.TeammateSaved(ALICE, BOT_A), scene, T0);
    assertThat(saved)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.speaker()).isEqualTo(BOT_A);
          assertThat(line.teamOnly()).isTrue();
          assertThat(line.text()).contains("Alice");
        });
    assertThat(director.on(new ChatMoment.TeammateSaved(BOT_A, ALICE), scene, T0.plusSeconds(3)))
        .as("humans do not speak when saved")
        .isEmpty();

    var triple = director.on(new ChatMoment.MultiKill(ALICE, 3), scene, T0.plusSeconds(6));
    assertThat(triple)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.speaker()).isIn(BOT_A, BOT_B);
          assertThat(line.teamOnly()).isTrue();
          assertThat(line.text()).contains("Alice").contains("3");
        });

    var penta = director.on(new ChatMoment.MultiKill(ALICE, 5), scene, T0.plusSeconds(12));
    assertThat(penta)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.speaker()).isIn(BOT_A, BOT_B);
          assertThat(line.teamOnly()).isFalse();
          assertThat(line.text()).contains("Alice").contains("5");
        });

    var urgent =
        director.on(
            new ChatMoment.FuseUrgent("red", "Red Team's bomb", 15), scene, T0.plusSeconds(18));
    assertThat(urgent)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.speaker()).isIn(BOT_A, BOT_B);
          assertThat(line.teamOnly()).isTrue();
          assertThat(line.text()).contains("Red Team's bomb").contains("15");
        });
  }

  @Test
  void directorHandlesExpandedHumanChatMentionsIntentsAndLiveSilenceOnOther() {
    var warmBot = botFor(ToneStyle.WARM);
    var cockyBot = botFor(ToneStyle.COCKY);
    var liveScene =
        new ChatScene(
            List.of(
                ChatDirectorTest.human(ALICE, "Alice", RED),
                ChatDirectorTest.member(BOT_A, "Jolly_Golem", warmBot, RED),
                ChatDirectorTest.member(BOT_B, "Smug_Fox", cockyBot, RED),
                ChatDirectorTest.member(BOT_C, "Blue_Sniper", botFor(ToneStyle.TERSE), BLUE)));

    assertThat(ChatDirector.mentionsAnyBot(liveScene, "hey jolly_golem cover me")).isTrue();
    assertThat(ChatDirector.mentionsAnyBot(liveScene, "superjolly_golem")).isFalse();

    var director =
        ChatDirectorTest.director(ChatDirectorTest.quickCooldown(ChatDirectorTest.settings(1)), 40);

    // Direct mention of a bonded bot vs unbonded bot picks the named bot and tailors warmth.
    var bondedMention =
        director.on(
            new ChatMoment.HumanSaid(ALICE, "jolly_golem ready?", false, Set.of(BOT_A)),
            liveScene,
            T0);
    assertThat(bondedMention)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.speaker()).isEqualTo(BOT_A);
          assertThat(line.teamOnly()).isFalse();
          assertThat(line.text()).contains("Alice");
        });

    var unbondedMention =
        director.on(
            new ChatMoment.HumanSaid(ALICE, "Smug_Fox where are you", true, Set.of(BOT_A)),
            liveScene,
            T0.plusSeconds(5));
    assertThat(unbondedMention)
        .singleElement()
        .satisfies(line -> {
          assertThat(line.speaker()).isEqualTo(BOT_B);
          assertThat(line.teamOnly()).isTrue();
          assertThat(line.text()).contains("Alice");
        });

    // Intents in live team chat reply in Team chat; OTHER is ignored mid-match.
    var offset = 10L;
    for (var phrase : List.of("glhf", "gg", "nice", "cover me", "kit?", "nuke?")) {
      var reply =
          director.on(
              new ChatMoment.HumanSaid(ALICE, phrase, true, Set.of()),
              liveScene,
              T0.plusSeconds(offset));
      assertThat(reply)
          .as("intent reply for '%s'", phrase)
          .singleElement()
          .satisfies(line -> {
            assertThat(line.speaker()).isIn(BOT_A, BOT_B);
            assertThat(line.teamOnly()).isTrue();
            assertThat(line.text()).doesNotContain("{", "}");
          });
      offset += 5;
    }

    assertThat(
            director.on(
                new ChatMoment.HumanSaid(ALICE, "cool map today", true, Set.of()),
                liveScene,
                T0.plusSeconds(offset)))
        .as("unclassified small talk is ignored during a live round")
        .isEmpty();
  }
}
