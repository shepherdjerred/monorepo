package com.shepherdjerred.thestorm.npcs.adapter.content;

import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentProblem;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance.Item;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance.Pet;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance.Slot;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** Loads optional presentation content during the same read as the NPC definitions. */
final class AppearanceLoader {
  static final String FILE = "npcs-presentation.yml";

  record Manifest(Map<String, Outfit> outfits, Map<String, Pet> pets) {
    Manifest {
      outfits = Map.copyOf(outfits);
      pets = Map.copyOf(pets);
    }
  }

  record Outfit(List<String> npcs, Map<Slot, Item> items) {
    Outfit {
      if (npcs.isEmpty() || items.isEmpty()) {
        throw new IllegalArgumentException("an outfit needs at least one NPC and one item");
      }
      npcs = List.copyOf(npcs);
      items = new NpcAppearance(items, Optional.empty()).equipment();
    }
  }

  private AppearanceLoader() {}

  static Result<Content, List<ContentProblem>> load(Path directory, Content content) {
    String yaml;
    try {
      yaml = Files.readString(directory.resolve(FILE));
    } catch (NoSuchFileException absent) {
      return Result.ok(content);
    } catch (IOException failure) {
      return Result.err(List.of(new ContentProblem(FILE, "", "cannot read: " + failure)));
    }
    return StrictYaml.parse(FILE, yaml, Manifest.class)
        .mapError(problems ->
            problems.stream()
                .map(problem ->
                    new ContentProblem(problem.source(), problem.path(), problem.message()))
                .toList())
        .flatMap(manifest -> apply(content, manifest));
  }

  private static Result<Content, List<ContentProblem>> apply(Content content, Manifest manifest) {
    var problems = new ArrayList<ContentProblem>();
    var outfits = new HashMap<String, Map<Slot, Item>>();
    manifest
        .outfits()
        .forEach((id, outfit) ->
            outfit
                .npcs()
                .forEach(npc -> {
                  if (!content.npcs().containsKey(npc)) {
                    problems.add(new ContentProblem(FILE, "outfits." + id, "unknown NPC: " + npc));
                  } else if (outfits.putIfAbsent(npc, outfit.items()) != null) {
                    problems.add(
                        new ContentProblem(
                            FILE, "outfits." + id, "NPC has multiple outfits: " + npc));
                  }
                }));
    manifest.pets().keySet().stream()
        .filter(npc -> !content.npcs().containsKey(npc))
        .forEach(npc -> problems.add(new ContentProblem(FILE, "pets." + npc, "unknown NPC")));
    if (!problems.isEmpty()) return Result.err(problems);

    var dressed = new HashMap<>(content.npcs());
    content
        .npcs()
        .forEach((id, npc) -> {
          if (outfits.containsKey(id) || manifest.pets().containsKey(id)) {
            dressed.put(
                id,
                npc.withAppearance(
                    new NpcAppearance(
                        outfits.getOrDefault(id, Map.of()),
                        Optional.ofNullable(manifest.pets().get(id)))));
          }
        });
    return Result.ok(
        new Content(dressed, content.dialogues(), content.schedules(), content.places()));
  }
}
