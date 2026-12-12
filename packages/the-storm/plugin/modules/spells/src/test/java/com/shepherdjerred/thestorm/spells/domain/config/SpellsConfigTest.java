package com.shepherdjerred.thestorm.spells.domain.config;

import static java.util.stream.Collectors.groupingBy;
import static java.util.stream.Collectors.mapping;
import static java.util.stream.Collectors.toUnmodifiableSet;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.spells.adapter.config.SpellsConfigFile;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class SpellsConfigTest {

  /**
   * Cooldown groups several spells share on purpose, with their members. Every other group has
   * exactly one spell, so a copied entry cannot silently share another spell's cooldown.
   */
  private static final Map<String, Set<SpellKind>> COOLDOWN_FAMILIES =
      Map.of("sky", Set.of(SpellKind.DAWN, SpellKind.DUSK));

  private static String shipped = "";

  @BeforeAll
  static void read() throws IOException {
    shipped =
        Files.readString(
            Path.of(Objects.requireNonNull(System.getProperty("thestorm.spells.config"))));
  }

  private static SpellsConfig parse(String yaml) {
    return SpellsConfigFile.parse("spells.yml", yaml)
        .fold(
            config -> config,
            problems -> {
              throw new AssertionError(problems.toString());
            });
  }

  private static List<Problem> problems(String yaml) {
    return SpellsConfigFile.parse("spells.yml", yaml).fold(config -> List.of(), errors -> errors);
  }

  private static boolean rejects(String yaml) {
    return !problems(yaml).isEmpty();
  }

  @Test
  void theShippedConfigParsesWithEverySpell() {
    var config = parse(shipped);

    assertThat(config.spells().all()).containsOnlyKeys(SpellKind.values());
    assertThat(config.spells().all().values()).allMatch(SpellEntry::enabled);
    assertThat(config.label()).isEqualTo("Spells");
  }

  @Test
  void everyEntryParsesIntoItsKindsSettings() {
    parse(shipped)
        .spells()
        .all()
        .forEach((kind, entry) -> assertThat(entry.settings()).isInstanceOf(kind.settingsType()));
  }

  @Test
  void theShippedSpellsSpanEveryTier() {
    var byTier =
        parse(shipped).spells().all().entrySet().stream()
            .collect(groupingBy(entry -> entry.getValue().tier(), toUnmodifiableSet()));

    assertThat(byTier).containsOnlyKeys(1, 2, 3, 4, 5);
  }

  @Test
  void eachTierHasOnlyThreeSpellsGrantedByTraining() {
    var byTier =
        parse(shipped).spells().all().values().stream()
            .filter(entry -> entry.enabled() && !entry.learned())
            .collect(groupingBy(SpellEntry::tier));
    assertThat(byTier).containsOnlyKeys(1, 2, 3, 4, 5);
    byTier.values().forEach(entries -> assertThat(entries).hasSize(3));
  }

  @Test
  void theQuestSpellsStayQuestOnly() {
    var learned =
        parse(shipped).spells().all().entrySet().stream()
            .filter(entry -> entry.getValue().learned())
            .map(Map.Entry::getKey)
            .toList();

    assertThat(learned).contains(SpellKind.CLEANSE, SpellKind.BLINK, SpellKind.CARPET);
  }

  @Test
  void onlyDeclaredFamiliesShareACooldown() {
    var groups =
        parse(shipped).spells().all().entrySet().stream()
            .collect(
                groupingBy(
                    entry -> entry.getValue().cooldownGroup(),
                    mapping(Map.Entry::getKey, toUnmodifiableSet())));

    groups.forEach((group, members) -> {
      if (COOLDOWN_FAMILIES.containsKey(group)) {
        assertThat(members).as(group).isEqualTo(COOLDOWN_FAMILIES.get(group));
      } else {
        assertThat(members).as(group).hasSize(1);
      }
    });
    assertThat(groups).containsKeys(COOLDOWN_FAMILIES.keySet().toArray(String[]::new));
  }

  @Test
  void everyFocusCastCostsReagents() {
    assertThat(parse(shipped).spells().all().values())
        .allSatisfy(entry -> assertThat(entry.reagents()).isNotEmpty());
  }

  @Test
  void entriesExposeTheirGateTerms() {
    var wall = parse(shipped).spells().entry(SpellKind.WALL);
    var terms = wall.terms();

    assertThat(terms.tier()).isEqualTo(wall.tier());
    assertThat(terms.cost().amounts()).isEqualTo(wall.reagents());
    assertThat(terms.cooldown()).hasSeconds(wall.cooldownSeconds());
    assertThat(terms.cooldownGroup()).isEqualTo("wall");
  }

  @Test
  void settingsAreReadAsTheirKindsType() {
    var book = parse(shipped).spells();

    assertThat(book.settings(SpellKind.WALL, SpellSettings.Wall.class).material())
        .isEqualTo("DEEPSLATE_BRICKS");
    assertThatThrownBy(() -> book.settings(SpellKind.WALL, SpellSettings.Carpet.class))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("wall settings are Wall");
  }

  @Test
  void aSpellbookNeedsEveryKindWithItsOwnSettings() {
    var entries = new EnumMap<>(parse(shipped).spells().all());
    var mark = entries.remove(SpellKind.MARK);

    assertThatThrownBy(() -> new Spellbook(entries))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("MARK");

    entries.put(SpellKind.MARK, Objects.requireNonNull(mark));
    entries.put(SpellKind.RECALL, mark);
    assertThatThrownBy(() -> new Spellbook(entries))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("recall settings must be Search, not None");
  }

  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      value = {
        "tier: 1|tier: 6",
        "tier: 1|tier: 0",
        "cooldownGroup: mark|cooldownGroup: Mark!",
        "cooldownSeconds: 60|cooldownSeconds: 0",
        "cooldownSeconds: 60|cooldownSeconds: 60.5",
        "REDSTONE: 15, LAPIS_LAZULI: 15|redstone: 15, LAPIS_LAZULI: 15",
        "REDSTONE: 15, LAPIS_LAZULI: 15|REDSTONE: 0, LAPIS_LAZULI: 15",
        "particle: PORTAL|particle: portal",
        "sound: block.respawn_anchor.set_spawn|sound: Block Anchor",
        "model: minecraft:compass|model: compass",
        "size: 3|size: 4",
        "width: 5|width: 50",
        "targetTime: 0|targetTime: 24000",
        "label: Spells|label: ' '",
        "maxStack: 16|maxStack: 0",
        "settings: { searchRadius: 3 }|settings: { searchRadius: 3, extra: 1 }",
        "settings: { searchRadius: 3 }|settings: {}",
        "settings: { searchRadius: 3 }|settings: { range: 3 }",
        "immuneEntities: [ENDER_DRAGON, WITHER, WARDEN, ELDER_GUARDIAN]|immuneEntities: [ender_dragon]",
      })
  void badValuesAreRejected(String good, String bad) {
    var broken = shipped.replaceFirst(Pattern.quote(good), Matcher.quoteReplacement(bad));

    assertThat(broken).isNotEqualTo(shipped);
    assertThat(rejects(broken)).isTrue();
  }

  @Test
  void aBadEntryIsReportedAtItsPath() {
    var broken =
        shipped.replaceFirst(
            Pattern.quote("settings: { searchRadius: 3 }"), "settings: { searchRadius: 3, x: 1 }");

    assertThat(problems(broken))
        .singleElement()
        .satisfies(problem -> assertThat(problem.path()).isEqualTo("spells.recall.settings.x"));
  }

  @Test
  void aMissingOrUnknownSpellIsRejectedByName() {
    var renamed = shipped.replaceFirst("\n  mark:\n", "\n  unmarked:\n");

    assertThat(problems(renamed))
        .extracting(Problem::path)
        .containsExactlyInAnyOrder("spells.unmarked", "spells.mark");
  }

  @Test
  void anEmptyEntryIsRejected() {
    var emptied = shipped.replaceFirst("\n  mark:\n", "\n  mark:\n  unused:\n");

    assertThat(problems(emptied))
        .extracting(Problem::path)
        .containsExactlyInAnyOrder("spells.unused", "spells.mark");
  }
}
