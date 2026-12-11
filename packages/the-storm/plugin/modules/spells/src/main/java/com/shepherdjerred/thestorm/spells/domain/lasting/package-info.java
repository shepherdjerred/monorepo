/**
 * Pure rules for spells that outlast their cast: buffs hooked into damage, zones that pulse,
 * strikes that land later, timed attribute modifiers and per-tick movement. The Paper adapter keeps
 * the world in step; everything here is plain state and arithmetic over passed-in time.
 */
@NullMarked
package com.shepherdjerred.thestorm.spells.domain.lasting;

import org.jspecify.annotations.NullMarked;
