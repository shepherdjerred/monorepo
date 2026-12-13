package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;

/**
 * What an event activity hands a player. Each variant has a stable compact encoding, so a granted
 * but undelivered reward is stored with its exact contents and survives later content edits.
 *
 * <p>Adding a variant (for example festival tokens or a title) means a record here, its case in
 * {@link #decode}, its YAML name in the adapter's mix-in, and its delivery in the Paper reward
 * giver; every {@code switch} over this type is exhaustive, so the compiler lists the rest.
 */
public sealed interface Reward {

  /** The stable stored form, for example {@code item:DIAMOND:2}. */
  String encode();

  /** {@code amount} of a vanilla item. */
  record Item(String material, int amount) implements Reward {
    public Item {
      requireMaterial(material);
      if (amount < 1 || amount > 64) {
        throw new IllegalArgumentException("item reward amount must be 1..64");
      }
    }

    @Override
    public String encode() {
      return "item:" + material + ":" + amount;
    }
  }

  /** Crystals paid from the server account. */
  record Crystals(long amount) implements Reward {
    public Crystals {
      if (amount < 1 || amount > 1_000_000) {
        throw new IllegalArgumentException("crystal reward amount must be 1..1000000");
      }
    }

    @Override
    public String encode() {
      return "crystals:" + amount;
    }
  }

  /** Festival Tokens paid from the server account. */
  record Tokens(long amount) implements Reward {
    public Tokens {
      if (amount < 1 || amount > 1_000_000) {
        throw new IllegalArgumentException("festival token reward amount must be 1..1000000");
      }
    }

    @Override
    public String encode() {
      return "tokens:" + amount;
    }
  }

  /** An exclusive title declared in the title catalog. */
  record Title(String title) implements Reward {
    public Title {
      if (!title.matches("[a-z0-9]+(?:[_-][a-z0-9]+)*")) {
        throw new IllegalArgumentException("invalid seasonal reward title: " + title);
      }
    }

    @Override
    public String encode() {
      return "title:" + title;
    }
  }

  /** Single-use scrolls of one spell. */
  record SpellScroll(String spell, int amount) implements Reward {
    public SpellScroll {
      if (!spell.matches("[a-z][a-z0-9_]{0,31}")) {
        throw new IllegalArgumentException("invalid spell id: " + spell);
      }
      if (amount < 1 || amount > 16) {
        throw new IllegalArgumentException("spell scroll amount must be 1..16");
      }
    }

    @Override
    public String encode() {
      return "scroll:" + spell + ":" + amount;
    }
  }

  /** A book that permanently teaches one spell. */
  record SpellBook(String spell) implements Reward {
    public SpellBook {
      if (!spell.matches("[a-z][a-z0-9_]{0,31}")) {
        throw new IllegalArgumentException("invalid spell id: " + spell);
      }
    }

    @Override
    public String encode() {
      return "book:" + spell;
    }
  }

  /** Storm Shards. */
  record Shards(int amount) implements Reward {
    public Shards {
      if (amount < 1 || amount > 64) {
        throw new IllegalArgumentException("shard reward amount must be 1..64");
      }
    }

    @Override
    public String encode() {
      return "shards:" + amount;
    }
  }

  /** One reward from its {@link #encode()} form; anything else is corrupt stored data. */
  static Reward decode(String encoded) {
    var parts = encoded.split(":", -1);
    return switch (parts[0]) {
      case "item" -> new Item(part(parts, 1, 3), Integer.parseInt(part(parts, 2, 3)));
      case "crystals" -> new Crystals(Long.parseLong(part(parts, 1, 2)));
      case "tokens" -> new Tokens(Long.parseLong(part(parts, 1, 2)));
      case "title" -> new Title(part(parts, 1, 2));
      case "scroll" -> new SpellScroll(part(parts, 1, 3), Integer.parseInt(part(parts, 2, 3)));
      case "book" -> new SpellBook(part(parts, 1, 2));
      case "shards" -> new Shards(Integer.parseInt(part(parts, 1, 2)));
      default -> throw new IllegalArgumentException("unknown stored seasonal reward: " + encoded);
    };
  }

  /** Several rewards joined with {@code ;}. */
  static String encodeAll(List<Reward> rewards) {
    if (rewards.isEmpty()) {
      throw new IllegalArgumentException("a reward grant must not be empty");
    }
    return rewards.stream().map(Reward::encode).collect(Collectors.joining(";"));
  }

  /** The rewards {@link #encodeAll} stored. */
  static List<Reward> decodeAll(String encoded) {
    return Arrays.stream(encoded.split(";", -1)).map(Reward::decode).toList();
  }

  /** A vanilla material name as Bukkit spells it; the adapter checks it names a real item. */
  static void requireMaterial(String material) {
    if (!material.matches("[A-Z][A-Z0-9_]*")) {
      throw new IllegalArgumentException("invalid material: " + material);
    }
  }

  private static String part(String[] parts, int index, int length) {
    if (parts.length != length) {
      throw new IllegalArgumentException(
          "malformed stored seasonal reward: " + String.join(":", parts));
    }
    return parts[index];
  }
}
