package com.shepherdjerred.thestorm.skills.app;

import java.util.UUID;

/** A named player and their ranked level (power level or single-skill level). */
public record RankedSkillPlayer(UUID playerId, String name, int powerLevel) {}
