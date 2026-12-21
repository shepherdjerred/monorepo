package com.shepherdjerred.thestorm.economy.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.economy.domain.Currency;
import com.shepherdjerred.thestorm.economy.domain.MoneyFormat;
import java.util.EnumMap;
import java.util.Locale;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class ConfiguredMoneyFormatterTest {

  private static final MoneyFormatter FORMATTER =
      new ConfiguredMoneyFormatter(new MoneyFormat(names()));

  private static Map<CurrencyId, Currency> names() {
    var map = new EnumMap<CurrencyId, Currency>(CurrencyId.class);
    map.put(CurrencyId.CRYSTALS, new Currency("crystal", "crystals", "CR"));
    map.put(CurrencyId.SND_CREDITS, new Currency("Credit", "Credits", "RC"));
    map.put(CurrencyId.VIGIL_EMBERS, new Currency("Vigil Ember", "Vigil Embers", "VE"));
    for (var currency : CurrencyId.values()) {
      map.putIfAbsent(currency, new Currency(currency.key(), currency.key() + "s", "T"));
    }
    return map;
  }

  @Test
  void wordsUseTheConfiguredSingularAndPlural() {
    assertThat(FORMATTER.words(Money.crystals(1))).isEqualTo("1 crystal");
    assertThat(FORMATTER.words(Money.crystals(0))).isEqualTo("0 crystals");
    assertThat(FORMATTER.words(Money.crystals(1250))).isEqualTo("1,250 crystals");
    assertThat(FORMATTER.words(Money.sndCredits(1))).isEqualTo("1 Credit");
    assertThat(FORMATTER.words(Money.vigilEmbers(1))).isEqualTo("1 Vigil Ember");
    assertThat(FORMATTER.words(Money.vigilEmbers(40))).isEqualTo("40 Vigil Embers");
  }

  @Test
  void symbolUsesTheConfiguredSymbol() {
    assertThat(FORMATTER.symbol(Money.crystals(1250))).isEqualTo("1,250 CR");
    assertThat(FORMATTER.symbol(Money.crystals(1))).isEqualTo("1 CR");
    assertThat(FORMATTER.symbol(Money.sndCredits(3))).isEqualTo("3 RC");
    assertThat(FORMATTER.symbol(Money.vigilEmbers(1250))).isEqualTo("1,250 VE");
  }

  @Test
  void separatorsIgnoreTheDefaultLocale() {
    var previous = Locale.getDefault();
    try {
      Locale.setDefault(Locale.FRANCE);
      assertThat(FORMATTER.words(Money.crystals(1_000_000))).isEqualTo("1,000,000 crystals");
    } finally {
      Locale.setDefault(previous);
    }
  }
}
