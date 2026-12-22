package com.shepherdjerred.thestorm.economy.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.Money;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class EconomyConfigTest {

  /** The file the server actually ships, relative to this module's project directory. */
  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/economy.yml");

  private static final Currency CRYSTAL = new Currency("crystal", "crystals", "CR");
  private static final Currency CREDIT = new Currency("Credit", "Credits", "RC");
  private static final Map<String, Currency> ALL = allCurrencies();

  private static Map<String, Currency> allCurrencies() {
    var map = new LinkedHashMap<String, Currency>();
    map.put("crystals", CRYSTAL);
    map.put("snd_credits", CREDIT);
    map.put("vigil_embers", new Currency("Vigil Ember", "Vigil Embers", "VE"));
    map.put("frost_marks", new Currency("Frost Mark", "Frost Marks", "FM"));
    map.put("heart_charms", new Currency("Heart Charm", "Heart Charms", "HC"));
    map.put("lucky_clovers", new Currency("Lucky Clover", "Lucky Clovers", "LC"));
    map.put("thaw_blossoms", new Currency("Thaw Blossom", "Thaw Blossoms", "TB"));
    map.put("bloom_petals", new Currency("Bloom Petal", "Bloom Petals", "BP"));
    map.put("sun_motes", new Currency("Sun Mote", "Sun Motes", "SM"));
    map.put("skyfire_sparks", new Currency("Skyfire Spark", "Skyfire Sparks", "SS"));
    map.put("tide_pearls", new Currency("Tide Pearl", "Tide Pearls", "TP"));
    map.put("harvest_sheaves", new Currency("Harvest Sheaf", "Harvest Sheaves", "HS"));
    map.put("lantern_sweets", new Currency("Lantern Sweet", "Lantern Sweets", "LS"));
    map.put("hearth_crumbs", new Currency("Hearth Crumb", "Hearth Crumbs", "HK"));
    return Map.copyOf(map);
  }

  private static final String VALID =
      """
      currencies:
        crystals:
          singular: crystal
          plural: crystals
          symbol: CR
        snd_credits:
          singular: Credit
          plural: Credits
          symbol: RC
        vigil_embers:
          singular: Vigil Ember
          plural: Vigil Embers
          symbol: VE
        frost_marks:
          singular: Frost Mark
          plural: Frost Marks
          symbol: FM
        heart_charms:
          singular: Heart Charm
          plural: Heart Charms
          symbol: HC
        lucky_clovers:
          singular: Lucky Clover
          plural: Lucky Clovers
          symbol: LC
        thaw_blossoms:
          singular: Thaw Blossom
          plural: Thaw Blossoms
          symbol: TB
        bloom_petals:
          singular: Bloom Petal
          plural: Bloom Petals
          symbol: BP
        sun_motes:
          singular: Sun Mote
          plural: Sun Motes
          symbol: SM
        skyfire_sparks:
          singular: Skyfire Spark
          plural: Skyfire Sparks
          symbol: SS
        tide_pearls:
          singular: Tide Pearl
          plural: Tide Pearls
          symbol: TP
        harvest_sheaves:
          singular: Harvest Sheaf
          plural: Harvest Sheaves
          symbol: HS
        lantern_sweets:
          singular: Lantern Sweet
          plural: Lantern Sweets
          symbol: LS
        hearth_crumbs:
          singular: Hearth Crumb
          plural: Hearth Crumbs
          symbol: HK
      startingBalance: 500
      baltopSize: 10
      """;

  @Test
  void theShippedFileParses() {
    var config = ConfigFiles.load(SHIPPED, EconomyConfig.class);
    assertThat(config).isEqualTo(new EconomyConfig(ALL, 100, 10));
    assertThat(config.startingCrystals()).isEqualTo(Money.crystals(100));
    assertThat(config.format().currency(CurrencyId.SND_CREDITS)).isEqualTo(CREDIT);
    assertThat(config.format().symbol(Money.sndCredits(3))).isEqualTo("3 RC");
    assertThat(config.format().words(Money.vigilEmbers(5))).isEqualTo("5 Vigil Embers");
  }

  @Test
  void aValidDocumentParses() {
    assertThat(StrictYaml.parse("economy.yml", VALID, EconomyConfig.class).isOk()).isTrue();
  }

  @Test
  void unknownKeysAreRejected() {
    var yaml = VALID + "interestRate: 5\n";
    assertThat(StrictYaml.parse("economy.yml", yaml, EconomyConfig.class).isOk()).isFalse();
  }

  @Test
  void missingKeysAreRejected() {
    var yaml = VALID.replace("baltopSize: 10\n", "");
    assertThat(StrictYaml.parse("economy.yml", yaml, EconomyConfig.class).isOk()).isFalse();
  }

  @Test
  void missingCurrencyNamesAreRejected() {
    var yaml = VALID.replace("    symbol: CR\n", "");
    assertThat(StrictYaml.parse("economy.yml", yaml, EconomyConfig.class).isOk()).isFalse();
  }

  @Test
  void everyCurrencyMustBeListedAndNoOther() {
    assertThatThrownBy(() -> new EconomyConfig(Map.of("crystals", CRYSTAL), 500, 10))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("snd_credits");
    var extra = new LinkedHashMap<>(ALL);
    extra.put("shards", CRYSTAL);
    assertThatThrownBy(() -> new EconomyConfig(extra, 500, 10))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("shards");
  }

  @Test
  void aNegativeStartingBalanceIsRejected() {
    var yaml = VALID.replace("startingBalance: 500", "startingBalance: -1");
    assertThat(StrictYaml.parse("economy.yml", yaml, EconomyConfig.class).isOk()).isFalse();
  }

  @Test
  void aZeroStartingBalanceIsAllowed() {
    assertThat(new EconomyConfig(ALL, 0, 10).startingCrystals()).isEqualTo(Money.crystals(0));
  }

  @Test
  void baltopSizeIsBounded() {
    assertThatThrownBy(() -> new EconomyConfig(ALL, 500, 0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new EconomyConfig(ALL, 500, EconomyConfig.MAX_BALTOP_SIZE + 1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(new EconomyConfig(ALL, 500, EconomyConfig.MAX_BALTOP_SIZE).baltopSize())
        .isEqualTo(EconomyConfig.MAX_BALTOP_SIZE);
  }

  @Test
  void currencyNamesMustBeTrimmedAndNonBlank() {
    assertThatThrownBy(() -> new Currency("", "crystals", "CR"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Currency("crystal", "  ", "CR"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Currency("crystal", "crystals", " CR"))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
