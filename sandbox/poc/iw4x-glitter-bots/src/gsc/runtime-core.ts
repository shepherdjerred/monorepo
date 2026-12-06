export const GSC_RUNTIME_CORE = `glitterSplitLines(raw)
{
\tlines = [];
\tif (!isDefined(raw) || raw == "")
\t{
\t\treturn lines;
\t}

\tlineStart = 0;
\tlineLen = 0;
\tfor (i = 0; i < raw.size; i++)
\t{
\t\tch = raw[i];
\t\tif (ch == "\\n" || ch == "\\r")
\t\t{
\t\t\tif (lineLen > 0)
\t\t\t{
\t\t\t\tlines[lines.size] = getSubStr(raw, lineStart, lineStart + lineLen);
\t\t\t}
\t\t\tif (ch == "\\r" && i < raw.size - 1 && raw[i + 1] == "\\n")
\t\t\t{
\t\t\t\ti++;
\t\t\t}
\t\t\tlineLen = 0;
\t\t\tlineStart = i + 1;
\t\t\tcontinue;
\t\t}
\t\tlineLen++;
\t}
\tif (lineLen > 0)
\t{
\t\tlines[lines.size] = getSubStr(raw, lineStart, lineStart + lineLen);
\t}
\treturn lines;
}

glitterPickLineFromFile(path)
{
\tif (!fileexists(path))
\t{
\t\treturn "";
\t}

\traw = fileread(path);
\tif (!isDefined(raw) || raw == "")
\t{
\t\treturn "";
\t}

\tlines = glitterSplitLines(raw);
\tif (lines.size == 0)
\t{
\t\treturn "";
\t}

\tidx = randomInt(lines.size);
\tchosen = lines[idx];
\tif (lines.size > 1 && isDefined(self.glitterLastLine) && chosen == self.glitterLastLine)
\t{
\t\tchosen = lines[(idx + 1) % lines.size];
\t}
\tself.glitterLastLine = chosen;
\treturn chosen;
}

glitterStripColors(str)
{
\tif (!isDefined(str) || str == "")
\t{
\t\treturn "";
\t}
\tout = "";
\tfor (i = 0; i < str.size; i++)
\t{
\t\tif (str[i] == "^" && i + 1 < str.size)
\t\t{
\t\t\ti++;
\t\t\tcontinue;
\t\t}
\t\tout = out + str[i];
\t}
\treturn out;
}

glitterReplaceToken(str, token, replacement)
{
\tif (!isDefined(str) || !isSubStr(str, token))
\t{
\t\treturn str;
\t}
\tresult = "";
\ttokenLen = token.size;
\ti = 0;
\twhile (i < str.size)
\t{
\t\tif (i + tokenLen <= str.size && getSubStr(str, i, i + tokenLen) == token)
\t\t{
\t\t\tresult = result + replacement;
\t\t\ti = i + tokenLen;
\t\t}
\t\telse
\t\t{
\t\t\tresult = result + getSubStr(str, i, i + 1);
\t\t\ti++;
\t\t}
\t}
\treturn result;
}

glitterFormatTokens(msg, targetName, streakVal)
{
\tout = msg;
\tif (isDefined(targetName) && targetName != "")
\t{
\t\tout = glitterReplaceToken(out, "{target}", glitterStripColors(targetName));
\t}
\tif (isDefined(streakVal))
\t{
\t\tout = glitterReplaceToken(out, "{streak}", "" + streakVal);
\t}
\treturn out;
}

glitterOnBotConnected()
{
\tfor (;;)
\t{
\t\tlevel waittill("bot_connected", bot);
\t\tif (isDefined(bot))
\t\t{
\t\t\tbot thread glitterInitBot();
\t\t}
\t}
}

glitterInitBot()
{
\tself endon("disconnect");

\tif (isDefined(self.glitterInitialized))
\t{
\t\treturn;
\t}
\tif (!isDefined(self.name))
\t{
\t\treturn;
\t}

\tnameKey = tolower(glitterStripColors(self.name));
\tif (!isDefined(level.glitterPersonas[nameKey]))
\t{
\t\treturn;
\t}

\tself.glitterInitialized = true;
\tpersona = level.glitterPersonas[nameKey];
\tself.glitterPersona = persona;
\tself.glitterPersonaId = persona.id;

\telapsed = 0.0;
\twhile (elapsed < 5.0)
\t{
\t\tif (isDefined(self.pers) && isDefined(self.pers["bots"]) && isDefined(self.pers["bots"]["behavior"]) && isDefined(self.pers["bots"]["skill"]))
\t\t{
\t\t\tbreak;
\t\t}
\t\twait 0.05;
\t\telapsed = elapsed + 0.05;
\t}

\t// Let Bot Warfare finish its own difficulty initialization before applying overrides.
\twait 0.25;

\tif (isDefined(self.pers) && isDefined(self.pers["bots"]) && isDefined(self.pers["bots"]["behavior"]))
\t{
\t\tself.pers["bots"]["behavior"]["camp"] = persona.camp;
\t\tself.pers["bots"]["behavior"]["follow"] = persona.follow;
\t\tself.pers["bots"]["behavior"]["sprint"] = persona.sprint;
\t\tself.pers["bots"]["behavior"]["jump"] = persona.jump;
\t\tself.pers["bots"]["behavior"]["strafe"] = persona.strafe;
\t\tself.pers["bots"]["behavior"]["crouch"] = persona.crouch;
\t\tself.pers["bots"]["behavior"]["nade"] = persona.nade;
\t\tself.pers["bots"]["behavior"]["switch"] = persona.switchWeapon;
\t\tself.pers["bots"]["behavior"]["quickscope"] = persona.quickscope;
\t}
\tif (isDefined(self.pers) && isDefined(self.pers["bots"]) && isDefined(self.pers["bots"]["skill"]))
\t{
\t\tself.pers["bots"]["skill"]["base"] = persona.skillBase;
\t}

\tprintconsole("GlitterBot: applied persona " + persona.id + " to " + self.name + "\\n");

\tself.glitterDeathStreak = 0;
\tself.glitterKillStreak = 0;
\tself.glitterLastEndedStreak = 0;
\tself.glitterLastDeathTime = 0;
\tself.glitterLastKiller = undefined;
\tself.glitterLastKillTime = 0;
\tself.glitterRapidKills = 0;
\tself.glitterLastChatTime = 0;
\tself.glitterLastLine = "";

\tself thread glitterWatchSpawnLoadout();
\tself thread glitterWatchKills();
\tself thread glitterWatchDeaths();
\tself thread glitterWatchBotEvents();
\tself thread glitterAmbientLoop();
}

glitterWatchSpawnLoadout()
{
\tself endon("disconnect");
\tlevel endon("game_ended");

\tpersona = self.glitterPersona;
\tif (!isDefined(persona) || !persona.hasLoadout || persona.primaries == "")
\t{
\t\treturn;
\t}

\tfor (;;)
\t{
\t\tself waittill("spawned_player");

\t\tif (getDvarInt("glitter_custom_loadouts") == 0)
\t\t{
\t\t\tcontinue;
\t\t}
\t\tif (tolower(getDvar("g_gametype")) == "gun")
\t\t{
\t\t\tcontinue;
\t\t}

\t\twait 0.15;

\t\tif (!isAlive(self))
\t\t{
\t\t\tcontinue;
\t\t}
\t\tif (randomInt(100) >= 65)
\t\t{
\t\t\tcontinue;
\t\t}

\t\tprimList = strTok(persona.primaries, ",");
\t\tif (primList.size == 0)
\t\t{
\t\t\tcontinue;
\t\t}

\t\tprimary = primList[randomInt(primList.size)];
\t\tself takeAllWeapons();
\t\tself giveWeapon(primary);
\t\tself giveMaxAmmo(primary);

\t\tif (persona.secondaries != "")
\t\t{
\t\t\tsecList = strTok(persona.secondaries, ",");
\t\t\tif (secList.size > 0)
\t\t\t{
\t\t\t\tsecondary = secList[randomInt(secList.size)];
\t\t\t\tself giveWeapon(secondary);
\t\t\t\tself giveMaxAmmo(secondary);
\t\t\t}
\t\t}
\t\tif (persona.offhands != "")
\t\t{
\t\t\toffList = strTok(persona.offhands, ",");
\t\t\tif (offList.size > 0)
\t\t\t{
\t\t\t\toffhand = offList[randomInt(offList.size)];
\t\t\t\tself giveWeapon(offhand);
\t\t\t\tself giveMaxAmmo(offhand);
\t\t\t}
\t\t}

\t\tself switchToWeapon(primary);
\t}
}`;
