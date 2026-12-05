package com.shepherdjerred.thestorm.discord.app;

import java.util.Optional;

/**
 * A human-involved Search and Destroy kill or death to announce in Discord.
 *
 * @param template the attack type's death message template with {@code %Killed%} and optionally
 *     {@code %Killer%}
 * @param victim the combatant who died
 * @param killer the combatant credited with the kill, if any
 */
public record RwfDeathEvent(String template, String victim, Optional<String> killer) {}
