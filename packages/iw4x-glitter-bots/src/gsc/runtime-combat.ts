export const GSC_RUNTIME_COMBAT = `glitterWatchKills()
{
\tself endon("disconnect");
\tlevel endon("game_ended");

\tfor (;;)
\t{
\t\tself waittill("killed_enemy");

\t\tself.glitterDeathStreak = 0;
\t\tself.glitterKillStreak = self.glitterKillStreak + 1;
\t\tstreak = self.glitterKillStreak;
\t\tif (isDefined(self.pers) && isDefined(self.pers["cur_kill_streak"]) && self.pers["cur_kill_streak"] > streak)
\t\t{
\t\t\tstreak = self.pers["cur_kill_streak"];
\t\t\tself.glitterKillStreak = streak;
\t\t}

\t\tnow = getTime();
\t\tif ((now - self.glitterLastKillTime) <= 4000)
\t\t{
\t\t\tself.glitterRapidKills = self.glitterRapidKills + 1;
\t\t}
\t\telse
\t\t{
\t\t\tself.glitterRapidKills = 1;
\t\t}
\t\tself.glitterLastKillTime = now;

\t\tvictim = self.lastkilledplayer;
\t\tvictimName = "";
\t\tvictimId = "";
\t\tvictimStreak = 0;
\t\tmod = undefined;

\t\tif (isDefined(victim))
\t\t{
\t\t\tif (isDefined(victim.name))
\t\t\t{
\t\t\t\tvictimName = glitterStripColors(victim.name);
\t\t\t}
\t\t\tif (isDefined(victim.glitterPersonaId))
\t\t\t{
\t\t\t\tvictimId = victim.glitterPersonaId;
\t\t\t}
\t\t\tif (isDefined(victim.glitterKillStreak) && victim.glitterKillStreak > victimStreak)
\t\t\t{
\t\t\t\tvictimStreak = victim.glitterKillStreak;
\t\t\t}
\t\t\tif (isDefined(victim.glitterLastEndedStreak) && isDefined(victim.glitterLastDeathTime) && (now - victim.glitterLastDeathTime) <= 250 && victim.glitterLastEndedStreak > victimStreak)
\t\t\t{
\t\t\t\tvictimStreak = victim.glitterLastEndedStreak;
\t\t\t}
\t\t\tif (isDefined(victim.lastKilledMeansOfDeath))
\t\t\t{
\t\t\t\tmod = victim.lastKilledMeansOfDeath;
\t\t\t}
\t\t}

\t\t// 1. Pair banter (45% chance when pair exists)
\t\tif (victimId != "" && self glitterSayPair(victimId, "kill", 45, victimName, streak))
\t\t{
\t\t\tcontinue;
\t\t}

\t\t// 2. First blood
\t\tif (!level.glitterFirstBloodDone)
\t\t{
\t\t\tlevel.glitterFirstBloodDone = true;
\t\t\tif (self glitterSayCategory("first_blood", 85, true, true, victimName, streak))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}

\t\t// 3. Shutdown (victim had streak >= 4)
\t\tif (victimStreak >= 4 && self glitterSayCategory("shutdown", 70, false, true, victimName, victimStreak))
\t\t{
\t\t\tcontinue;
\t\t}

\t\t// 4. Revenge
\t\tif (isDefined(victim) && isDefined(self.glitterLastKiller) && victim == self.glitterLastKiller)
\t\t{
\t\t\tself.glitterLastKiller = undefined;
\t\t\tif (self glitterSayCategory("revenge", 65, false, true, victimName, streak))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}

\t\t// 5. Multikill (2+ kills within 4s)
\t\tif (self.glitterRapidKills >= 2 && self glitterSayCategory("multikill", 70, false, true, victimName, self.glitterRapidKills))
\t\t{
\t\t\tcontinue;
\t\t}

\t\t// 6. Kill streaks
\t\tif (streak >= 10)
\t\t{
\t\t\tif (self glitterSayCategory("streak_godlike", 75, false, true, victimName, streak))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}
\t\telse if (streak >= 5 && (streak == 5 || streak == 7 || streak == 9))
\t\t{
\t\t\tif (self glitterSayCategory("streak_high", 65, false, true, victimName, streak))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}
\t\telse if (streak == 3 || streak == 4)
\t\t{
\t\t\tif (self glitterSayCategory("streak_low", 50, false, true, victimName, streak))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}

\t\t// 7. Weapon / method kill category or generic kill
\t\tweap = self getCurrentWeapon();
\t\tcat = glitterDetectKillWeaponCategory(weap, mod);
\t\tkillChance = 28;
\t\tif (cat != "kill_generic")
\t\t{
\t\t\tkillChance = 45;
\t\t}
\t\tif (!self glitterSayCategory(cat, killChance, false, true, victimName, streak) && cat != "kill_generic")
\t\t{
\t\t\tself glitterSayCategory("kill_generic", killChance, false, true, victimName, streak);
\t\t}
\t}
}

glitterWatchDeaths()
{
\tself endon("disconnect");
\tlevel endon("game_ended");

\tfor (;;)
\t{
\t\tself waittill("death");

\t\tself.glitterLastEndedStreak = self.glitterKillStreak;
\t\tself.glitterLastDeathTime = getTime();
\t\tself.glitterKillStreak = 0;
\t\tself.glitterDeathStreak = self.glitterDeathStreak + 1;

\t\tattacker = self.lastattacker;
\t\tattackerName = "";
\t\tattackerId = "";
\t\tmod = undefined;
\t\tif (isDefined(self.lastKilledMeansOfDeath))
\t\t{
\t\t\tmod = self.lastKilledMeansOfDeath;
\t\t}

\t\t// 1. Suicide / fall / world death
\t\tif (!isDefined(attacker) || attacker == self || !isPlayer(attacker))
\t\t{
\t\t\tself glitterSayCategory("suicide_fall", 65, false, true, "", self.glitterDeathStreak);
\t\t\tcontinue;
\t\t}

\t\tself.glitterLastKiller = attacker;
\t\tif (isDefined(attacker.name))
\t\t{
\t\t\tattackerName = glitterStripColors(attacker.name);
\t\t}
\t\tif (isDefined(attacker.glitterPersonaId))
\t\t{
\t\t\tattackerId = attacker.glitterPersonaId;
\t\t}

\t\t// 2. Tilt (deathStreak >= 3)
\t\tif (self.glitterDeathStreak >= 3 && self glitterSayCategory("tilt", 60, false, true, attackerName, self.glitterDeathStreak))
\t\t{
\t\t\tcontinue;
\t\t}

\t\t// 3. Pair banter (45% chance when pair exists)
\t\tif (attackerId != "" && self glitterSayPair(attackerId, "death", 45, attackerName, self.glitterDeathStreak))
\t\t{
\t\t\tcontinue;
\t\t}

\t\t// 4. Method-specific or generic death
\t\tcat = glitterDetectDeathWeaponCategory(attacker, mod);
\t\tdeathChance = 24;
\t\tif (cat != "death_generic")
\t\t{
\t\t\tdeathChance = 40;
\t\t}
\t\tif (!self glitterSayCategory(cat, deathChance, false, true, attackerName, self.glitterDeathStreak) && cat != "death_generic")
\t\t{
\t\t\tself glitterSayCategory("death_generic", deathChance, false, true, attackerName, self.glitterDeathStreak);
\t\t}
\t}
}

glitterWatchBotEvents()
{
\tself endon("disconnect");
\tlevel endon("game_ended");

\tfor (;;)
\t{
\t\tself waittill("bot_event", msg, a, b, c, d, e, f, g);
\t\tif (isDefined(msg) && msg == "killstreak")
\t\t{
\t\t\tself glitterSayCategory("killstreak_called", 70, false, true, "", self.glitterKillStreak);
\t\t}
\t}
}

glitterAmbientLoop()
{
\tself endon("disconnect");
\tlevel endon("game_ended");

\twait 15 + randomInt(25);

\tfor (;;)
\t{
\t\twait 20 + randomInt(25);
\t\tif (!isAlive(self))
\t\t{
\t\t\tcontinue;
\t\t}
\t\tself glitterSayCategory("ambient", 18, false, true, "", self.glitterKillStreak);
\t}
}`;
