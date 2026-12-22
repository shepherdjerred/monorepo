package com.shepherdjerred.thestorm.architecture;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.dataformat.yaml.YAMLMapper;

/**
 * Guardrails for per-module player-facing copy catalogs ({@code src/main/resources/copy/*.yml}):
 * every defined key must be referenced by its module, and new player-facing strings must not be
 * inlined directly into Paper send calls.
 */
final class CopyCatalogTest {

  private static final Path MODULES_DIR = Path.of("../modules");
  private static final YAMLMapper YAML = YAMLMapper.builder().build();
  private static final Pattern INLINE_SEND_LITERAL =
      Pattern.compile(
          "(?:sendMessage|sendActionBar)\\s*\\(\\s*Component\\.text\\s*\\(\\s*\"[^\"]*[A-Za-z]{2,}[^\"]*\""
              + "|HouseStyle\\.(?:info|success|error)\\s*\\([^,]+,\\s*Component\\.text\\s*\\(\\s*\"[^\"]*[A-Za-z]{2,}[^\"]*\"");

  @Test
  void everyCopyKeyIsReferencedInItsModule() throws IOException {
    var unused = new ArrayList<String>();
    try (Stream<Path> modules = Files.list(MODULES_DIR)) {
      for (var moduleDir : modules.filter(Files::isDirectory).sorted().toList()) {
        var mod = moduleDir.getFileName().toString();
        var copyFile = moduleDir.resolve("src/main/resources/copy/" + mod + ".yml");
        if (!Files.isRegularFile(copyFile)) {
          continue;
        }
        var className = mod.substring(0, 1).toUpperCase(Locale.ROOT) + mod.substring(1) + "Copy";
        var sourceCorpus =
            readJavaSources(moduleDir.resolve("src/main/java"))
                .replaceAll("\\s*\\.\\s*", ".")
                .replaceAll("\\s*::\\s*", "::");
        var root = YAML.readTree(copyFile.toFile());
        var methods = new ArrayList<String>();
        collectMethodNames(root, List.of(), methods);
        for (var method : methods) {
          var directCall = className + "." + method + "(";
          var methodRef = className + "::" + method;
          if (!sourceCorpus.contains(directCall) && !sourceCorpus.contains(methodRef)) {
            unused.add(mod + ": " + className + "." + method);
          }
        }
      }
    }
    assertThat(unused).as("Unused copy catalog keys").isEmpty();
  }

  @Test
  void noInlinePlayerFacingStringLiteralsInSendCalls() throws IOException {
    var violations = new ArrayList<String>();
    try (Stream<Path> modules = Files.list(MODULES_DIR)) {
      for (var moduleDir : modules.filter(Files::isDirectory).sorted().toList()) {
        var javaRoot = moduleDir.resolve("src/main/java");
        if (!Files.isDirectory(javaRoot)) {
          continue;
        }
        try (Stream<Path> walk = Files.walk(javaRoot)) {
          for (var file : walk.filter(p -> p.toString().endsWith(".java")).sorted().toList()) {
            var content = Files.readString(file);
            var matcher = INLINE_SEND_LITERAL.matcher(content);
            while (matcher.find()) {
              violations.add(MODULES_DIR.relativize(file) + ": " + matcher.group());
            }
          }
        }
      }
    }
    assertThat(violations)
        .as("Inline player-facing string literals in sendMessage/sendActionBar/HouseStyle")
        .isEmpty();
  }

  private static String readJavaSources(Path javaRoot) throws IOException {
    if (!Files.isDirectory(javaRoot)) {
      return "";
    }
    var sb = new StringBuilder();
    try (Stream<Path> walk = Files.walk(javaRoot)) {
      for (var file : walk.filter(p -> p.toString().endsWith(".java")).sorted().toList()) {
        sb.append(Files.readString(file)).append('\n');
      }
    }
    return sb.toString();
  }

  private static void collectMethodNames(JsonNode node, List<String> prefix, List<String> out) {
    for (var prop : node.properties()) {
      var path = new ArrayList<>(prefix);
      path.add(prop.getKey());
      var value = prop.getValue();
      if (value.isObject()) {
        collectMethodNames(value, path, out);
      } else {
        out.add(toMethodName(path));
      }
    }
  }

  private static String toMethodName(List<String> path) {
    var sb = new StringBuilder();
    var first = true;
    for (var segment : path) {
      for (var word : segment.split("_", -1)) {
        if (word.isEmpty()) {
          continue;
        }
        if (first) {
          sb.append(word);
          first = false;
        } else {
          sb.append(Character.toUpperCase(word.charAt(0))).append(word.substring(1));
        }
      }
    }
    return sb.toString();
  }
}
