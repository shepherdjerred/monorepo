package com.shepherdjerred.thestorm.towns.domain.town;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * A player town or camp.
 *
 * @param id stable id
 * @param name unique (ignoring case) display name; a camp uses its founder's account name
 * @param createdAt when it was founded
 * @param members every member and role; one owner, or no members while in historical custody
 * @param governorLevel the owner's Governor level when last seen online (0 to {@link
 *     #MAX_GOVERNOR_LEVEL}), which sets how much land a town may hold while they are away
 * @param kind camp or town
 * @param lastActive when a camp member was last on the server; empty for a town
 * @param activeDays distinct UTC calendar days on which a camp member was seen, counting the
 *     founding day; 0 for a town
 * @param expiryWarned whether the camp's members have already been warned about this idle period
 * @param historicalCustody an archived town with an unidentified mayor, held without player members
 * @param autoClaim whether members who may claim take a bordering chunk by building in it
 * @param grants what staff have given it beyond the shared rules
 */
public record Town(
    UUID id,
    String name,
    Instant createdAt,
    Map<UUID, TownRole> members,
    int governorLevel,
    TownKind kind,
    Optional<Instant> lastActive,
    int activeDays,
    boolean expiryWarned,
    boolean historicalCustody,
    boolean autoClaim,
    StaffGrants grants) {

  /** The highest Governor level, matching the tracks module's highest level. */
  public static final int MAX_GOVERNOR_LEVEL = 5;

  /** Checks the member list, the name, the Governor level, and a camp's clock. */
  public Town {
    members = Map.copyOf(members);
    var owners = members.values().stream().filter(role -> role == TownRole.OWNER).count();
    if (historicalCustody && (!members.isEmpty() || governorLevel != 0 || kind != TownKind.TOWN)) {
      throw new IllegalArgumentException("staff-custody historical towns have no player members");
    }
    if (!historicalCustody && owners != 1) {
      throw new IllegalArgumentException(
          "town " + name + " must have exactly one owner, has " + owners);
    }
    if (!TownNames.isValid(name)) {
      throw new IllegalArgumentException("invalid town name: " + name);
    }
    if (governorLevel < 0 || governorLevel > MAX_GOVERNOR_LEVEL) {
      throw new IllegalArgumentException(
          "governor level must be 0.." + MAX_GOVERNOR_LEVEL + ": " + governorLevel);
    }
    if (kind == TownKind.CAMP && lastActive.isEmpty()) {
      throw new IllegalArgumentException("a camp records when a member was last seen");
    }
    if (kind == TownKind.CAMP && activeDays < 1) {
      throw new IllegalArgumentException("a camp has been active on at least its founding day");
    }
    if (kind == TownKind.TOWN && (lastActive.isPresent() || expiryWarned || activeDays != 0)) {
      throw new IllegalArgumentException("a town has no activity clock");
    }
    if (kind == TownKind.TOWN && grants.keptUntil().isPresent()) {
      throw new IllegalArgumentException("only a camp can be kept from lapsing");
    }
  }

  /**
   * A new town with {@code founder} as its owner and only member, at Governor level 0 until {@link
   * #withGovernorLevel} records the founder's.
   */
  public static Town found(UUID id, String name, Instant createdAt, UUID founder) {
    return new Town(
        id,
        name,
        createdAt,
        Map.of(founder, TownRole.OWNER),
        0,
        TownKind.TOWN,
        Optional.empty(),
        0,
        false,
        false,
        true,
        StaffGrants.NONE);
  }

  /** A recorded town whose mayor has not been identified. No player receives ownership. */
  public static Town historical(UUID id, String name, Instant createdAt) {
    return new Town(
        id,
        name,
        createdAt,
        Map.of(),
        0,
        TownKind.TOWN,
        Optional.empty(),
        0,
        false,
        true,
        true,
        StaffGrants.NONE);
  }

  /** A new camp named {@code name}, owned by {@code founder}, active as of {@code createdAt}. */
  public static Town camp(UUID id, String name, Instant createdAt, UUID founder) {
    return new Town(
        id,
        name,
        createdAt,
        Map.of(founder, TownRole.OWNER),
        0,
        TownKind.CAMP,
        Optional.of(createdAt),
        1,
        false,
        false,
        true,
        StaffGrants.NONE);
  }

  public boolean isCamp() {
    return kind == TownKind.CAMP;
  }

  public Optional<TownRole> roleOf(UUID player) {
    return Optional.ofNullable(members.get(player));
  }

  public UUID owner() {
    return mayor()
        .orElseThrow(() -> new IllegalStateException("town mayor is unassigned: " + name));
  }

  /** Staff-custody historical towns have no player mayor. */
  public Optional<UUID> mayor() {
    return members.entrySet().stream()
        .filter(entry -> entry.getValue() == TownRole.OWNER)
        .map(Map.Entry::getKey)
        .findFirst();
  }

  /** A copy where {@code player} has {@code role}, joining if they were not a member. */
  public Town withMember(UUID player, TownRole role) {
    var next = new HashMap<>(members);
    next.put(player, role);
    return copy(name, next, governorLevel);
  }

  /** A copy without {@code player}. */
  public Town withoutMember(UUID player) {
    var next = new HashMap<>(members);
    next.remove(player);
    return copy(name, next, governorLevel);
  }

  /**
   * A copy owned by {@code member}, whose Governor level is {@code level}; the old owner stays on
   * as an assistant.
   */
  public Town transferredTo(UUID member, int level) {
    if (historicalCustody) {
      return new Town(
          id,
          name,
          createdAt,
          Map.of(member, TownRole.OWNER),
          level,
          TownKind.TOWN,
          Optional.empty(),
          0,
          false,
          false,
          autoClaim,
          grants);
    }
    var next = new HashMap<>(members);
    next.put(owner(), TownRole.ASSISTANT);
    next.put(member, TownRole.OWNER);
    return copy(name, next, level);
  }

  public Town renamed(String newName) {
    return copy(newName, members, governorLevel);
  }

  public Town withGovernorLevel(int level) {
    return copy(name, members, level);
  }

  /**
   * A camp whose idle clock starts at {@code at}. The first time a member is seen on a later UTC
   * calendar day than the last, that day counts as one more active day.
   */
  public Town seen(Instant at) {
    if (!isCamp()) {
      throw new IllegalArgumentException("only a camp records activity");
    }
    var days = seenOnDayOf(at) ? activeDays : activeDays + 1;
    return clock(Optional.of(at), days, false);
  }

  /**
   * Whether a member was last seen on or after the UTC calendar day of {@code at}, so seeing one at
   * {@code at} adds no active day.
   */
  public boolean seenOnDayOf(Instant at) {
    return lastActive.map(last -> !utcDay(at).isAfter(utcDay(last))).orElse(false);
  }

  /** A camp whose members have been warned for the current idle period. */
  public Town warned() {
    if (!isCamp()) {
      throw new IllegalArgumentException("only a camp warns about expiry");
    }
    return clock(lastActive, activeDays, true);
  }

  /** A copy whose members who may claim do, or do not, take bordering chunks they build in. */
  public Town withAutoClaim(boolean on) {
    return new Town(
        id,
        name,
        createdAt,
        members,
        governorLevel,
        kind,
        lastActive,
        activeDays,
        expiryWarned,
        historicalCustody,
        on,
        grants);
  }

  public Town withBonusChunks(int chunks) {
    return granted(expiryWarned, grants.withBonus(chunks));
  }

  /** This camp, which cannot lapse before {@code at}. Members are warned again before then. */
  public Town keptUntil(Instant at) {
    if (!isCamp()) {
      throw new IllegalArgumentException("only a camp can be kept from lapsing");
    }
    return granted(false, grants.until(at));
  }

  private Town granted(boolean warned, StaffGrants next) {
    return new Town(
        id,
        name,
        createdAt,
        members,
        governorLevel,
        kind,
        lastActive,
        activeDays,
        warned,
        historicalCustody,
        autoClaim,
        next);
  }

  /** This camp as a town named {@code newName}, owned at Governor {@code level}. */
  public Town chartered(String newName, int level) {
    if (!isCamp()) {
      throw new IllegalArgumentException("only a camp can be chartered");
    }
    return new Town(
        id,
        newName,
        createdAt,
        members,
        level,
        TownKind.TOWN,
        Optional.empty(),
        0,
        false,
        false,
        autoClaim,
        grants.chartered());
  }

  private Town copy(String nextName, Map<UUID, TownRole> nextMembers, int level) {
    return new Town(
        id,
        nextName,
        createdAt,
        nextMembers,
        level,
        kind,
        lastActive,
        activeDays,
        expiryWarned,
        historicalCustody,
        autoClaim,
        grants);
  }

  private Town clock(Optional<Instant> active, int days, boolean warned) {
    return new Town(
        id,
        name,
        createdAt,
        members,
        governorLevel,
        kind,
        active,
        days,
        warned,
        false,
        autoClaim,
        grants);
  }

  private static LocalDate utcDay(Instant at) {
    return LocalDate.ofInstant(at, ZoneOffset.UTC);
  }
}
