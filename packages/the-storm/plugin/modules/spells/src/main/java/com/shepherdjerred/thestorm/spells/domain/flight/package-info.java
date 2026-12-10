/**
 * Spell flight: who is flying or projecting their spirit by a spell, until when, and the state that
 * puts them back as they were (game mode, flight flags and, for a spirit, where their body stands).
 * The snapshot also travels as a marker on the player, so a crash mid-flight is undone at the next
 * join. Plain state and arithmetic over passed-in time.
 */
@NullMarked
package com.shepherdjerred.thestorm.spells.domain.flight;

import org.jspecify.annotations.NullMarked;
