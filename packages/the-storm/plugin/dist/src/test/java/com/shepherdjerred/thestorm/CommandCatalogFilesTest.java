package com.shepherdjerred.thestorm;

import static java.util.stream.Collectors.toUnmodifiableSet;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.commands.CommandAudience;
import com.shepherdjerred.thestorm.core.commands.CommandEntry;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

/**
 * Every module's {@code commands/<module>.yml} parses together: no unknown keys, no label in two
 * modules, and only known categories. Registration then proves at startup that each root has one.
 */
final class CommandCatalogFilesTest {

  @Test
  void everyModuleCatalogLoadsTogether() throws IOException {
    var catalog = CatalogCommands.load(getClass().getClassLoader()).catalog();

    Path modules = Path.of("..", "modules");
    try (var files = Files.list(modules)) {
      var expected =
          files
              .map(module ->
                  module.resolve("src/main/resources/commands/" + module.getFileName() + ".yml"))
              .filter(Files::exists)
              .map(file -> "commands/" + file.getFileName())
              .collect(toUnmodifiableSet());
      var loaded =
          catalog.entries().stream()
              .map(entry -> catalog.owner(entry.name()).orElseThrow())
              .collect(toUnmodifiableSet());
      assertThat(loaded).isEqualTo(expected);
    }
    assertThat(catalog.find("hub")).map(CommandEntry::name).hasValue("spawn");
    assertThat(catalog.owner("map")).hasValue("commands/qol.yml");
    assertThat(catalog.owner("livemap")).hasValue("commands/qol.yml");
    assertThat(catalog.owner("website")).hasValue("commands/messages.yml");
    assertThat(catalog.owner("suicide")).hasValue("commands/snd.yml");
    assertThat(catalog.find("snd")).map(CommandEntry::name).hasValue("snd");
    assertThat(catalog.find("searchanddestroy")).map(CommandEntry::name).hasValue("snd");
    assertThat(catalog.find("rwfbots")).map(CommandEntry::name).hasValue("sndbots");
    assertThat(catalog.find("w")).map(CommandEntry::name).hasValue("msg");
    assertThat(catalog.find("?")).map(CommandEntry::name).hasValue("help");
    assertThat(catalog.entries())
        .filteredOn(entry -> entry.audience() == CommandAudience.PLAYER)
        .allSatisfy(entry -> assertThat(entry.page()).isPresent());
  }
}
