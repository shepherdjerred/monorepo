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
\t\tif (victimId != "" && randomInt(100) < 45)
\t\t{
\t\t\tpairMsg = self glitterPickPairLine(victimId, "kill");
\t\t\tif (pairMsg != "")
\t\t\t{
\t\t\t\tpairMsg = glitterFormatTokens(pairMsg, victimName, streak);
\t\t\t\tif (self glitterTrySay(pairMsg, 100, false, true))
\t\t\t\t{
\t\t\t\t\tcontinue;
\t\t\t\t}
\t\t\t}
\t\t}

\t\t// 2. First blood
\t\tif (!level.glitterFirstBloodDone)
\t\t{
\t\t\tlevel.glitterFirstBloodDone = true;
\t\t\tfbMsg = self glitterPickLine("first_blood");
\t\t\tfbMsg = glitterFormatTokens(fbMsg, victimName, streak);
\t\t\tif (self glitterTrySay(fbMsg, 85, true, true))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}

\t\t// 3. Shutdown (victim had streak >= 4)
\t\tif (victimStreak >= 4)
\t\t{
\t\t\tsdMsg = self glitterPickLine("shutdown");
\t\t\tsdMsg = glitterFormatTokens(sdMsg, victimName, victimStreak);
\t\t\tif (self glitterTrySay(sdMsg, 70, false, true))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}

\t\t// 4. Revenge
\t\tif (isDefined(victim) && isDefined(self.glitterLastKiller) && victim == self.glitterLastKiller)
\t\t{
\t\t\tself.glitterLastKiller = undefined;
\t\t\trevMsg = self glitterPickLine("revenge");
\t\t\trevMsg = glitterFormatTokens(revMsg, victimName, streak);
\t\t\tif (self glitterTrySay(revMsg, 65, false, true))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}

\t\t// 5. Multikill (2+ kills within 4s)
\t\tif (self.glitterRapidKills >= 2)
\t\t{
\t\t\tmkMsg = self glitterPickLine("multikill");
\t\t\tmkMsg = glitterFormatTokens(mkMsg, victimName, self.glitterRapidKills);
\t\t\tif (self glitterTrySay(mkMsg, 70, false, true))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}

\t\t// 6. Kill streaks
\t\tif (streak >= 10)
\t\t{
\t\t\tksMsg = self glitterPickLine("streak_godlike");
\t\t\tksMsg = glitterFormatTokens(ksMsg, victimName, streak);
\t\t\tif (self glitterTrySay(ksMsg, 75, false, true))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}
\t\telse if (streak >= 5 && (streak == 5 || streak == 7 || streak == 9))
\t\t{
\t\t\tksMsg = self glitterPickLine("streak_high");
\t\t\tksMsg = glitterFormatTokens(ksMsg, victimName, streak);
\t\t\tif (self glitterTrySay(ksMsg, 65, false, true))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}
\t\telse if (streak == 3 || streak == 4)
\t\t{
\t\t\tksMsg = self glitterPickLine("streak_low");
\t\t\tksMsg = glitterFormatTokens(ksMsg, victimName, streak);
\t\t\tif (self glitterTrySay(ksMsg, 50, false, true))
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
\t\tmsg = self glitterPickLine(cat);
\t\tif (msg == "")
\t\t{
\t\t\tmsg = self glitterPickLine("kill_generic");
\t\t}
\t\tmsg = glitterFormatTokens(msg, victimName, streak);
\t\tself glitterTrySay(msg, killChance, false, true);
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
\t\t\tsMsg = self glitterPickLine("suicide_fall");
\t\t\tsMsg = glitterFormatTokens(sMsg, "", self.glitterDeathStreak);
\t\t\tself glitterTrySay(sMsg, 65, false, true);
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
\t\tif (self.glitterDeathStreak >= 3)
\t\t{
\t\t\ttiltMsg = self glitterPickLine("tilt");
\t\t\ttiltMsg = glitterFormatTokens(tiltMsg, attackerName, self.glitterDeathStreak);
\t\t\tif (self glitterTrySay(tiltMsg, 60, false, true))
\t\t\t{
\t\t\t\tcontinue;
\t\t\t}
\t\t}

\t\t// 3. Pair banter (45% chance when pair exists)
\t\tif (attackerId != "" && randomInt(100) < 45)
\t\t{
\t\t\tpairMsg = self glitterPickPairLine(attackerId, "death");
\t\t\tif (pairMsg != "")
\t\t\t{
\t\t\t\tpairMsg = glitterFormatTokens(pairMsg, attackerName, self.glitterDeathStreak);
\t\t\t\tif (self glitterTrySay(pairMsg, 100, false, true))
\t\t\t\t{
\t\t\t\t\tcontinue;
\t\t\t\t}
\t\t\t}
\t\t}

\t\t// 4. Method-specific or generic death
\t\tcat = glitterDetectDeathWeaponCategory(attacker, mod);
\t\tdeathChance = 24;
\t\tif (cat != "death_generic")
\t\t{
\t\t\tdeathChance = 40;
\t\t}
\t\tmsg = self glitterPickLine(cat);
\t\tif (msg == "")
\t\t{
\t\t\tmsg = self glitterPickLine("death_generic");
\t\t}
\t\tmsg = glitterFormatTokens(msg, attackerName, self.glitterDeathStreak);
\t\tself glitterTrySay(msg, deathChance, false, true);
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
\t\t\tksLine = self glitterPickLine("killstreak_called");
\t\t\tksLine = glitterFormatTokens(ksLine, "", self.glitterKillStreak);
\t\t\tself glitterTrySay(ksLine, 70, false, true);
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
\t\tline = self glitterPickLine("ambient");
\t\tline = glitterFormatTokens(line, "", self.glitterKillStreak);
\t\tself glitterTrySay(line, 18, false, true);
\t}
}`;
