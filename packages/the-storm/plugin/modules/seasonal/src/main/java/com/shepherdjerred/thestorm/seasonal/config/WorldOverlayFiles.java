package com.shepherdjerred.thestorm.seasonal.config;

import static java.nio.charset.StandardCharsets.UTF_8;
import static java.util.Comparator.comparing;
import static java.util.stream.Collectors.joining;

import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.seasonal.domain.WorldOverlaySpec;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPInputStream;

/** Loads repository-owned {@code *.json.gz} seasonal world overlay blueprints from disk. */
public final class WorldOverlayFiles {

  private WorldOverlayFiles() {}

  /** Loads all {@code *.json.gz} overlay specs from {@code directory}, if the directory exists. */
  public static List<WorldOverlaySpec> loadDirectory(Path directory) {
    if (!Files.isDirectory(directory)) {
      return List.of();
    }
    try (var stream = Files.list(directory)) {
      var files =
          stream
              .filter(path -> path.getFileName().toString().endsWith(".json.gz"))
              .sorted(comparing(path -> path.getFileName().toString()))
              .toList();
      var specs = new ArrayList<WorldOverlaySpec>(files.size());
      for (var file : files) {
        specs.add(loadFile(file));
      }
      return List.copyOf(specs);
    } catch (IOException e) {
      throw new IllegalStateException(
          "Could not read seasonal overlays directory: " + directory, e);
    }
  }

  /** Loads and validates one gzipped JSON seasonal world overlay spec. */
  public static WorldOverlaySpec loadFile(Path file) {
    String json;
    try (var in = new GZIPInputStream(Files.newInputStream(file))) {
      json = new String(in.readAllBytes(), UTF_8);
    } catch (IOException e) {
      throw new IllegalStateException("Could not read seasonal overlay: " + file, e);
    }
    return switch (StrictYaml.parseJson(file.toString(), json, WorldOverlaySpec.class)) {
      case Result.Ok<WorldOverlaySpec, List<Problem>>(var value) -> value;
      case Result.Err<WorldOverlaySpec, List<Problem>>(var problems) ->
          throw new IllegalStateException(
              "Invalid seasonal overlay "
                  + file
                  + ":\n"
                  + problems.stream().map(Problem::toString).collect(joining("\n")));
    };
  }
}
