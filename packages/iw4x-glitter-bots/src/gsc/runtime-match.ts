export const GSC_RUNTIME_MATCH = `glitterIsWinterMap(mapname)
{
\tm = tolower(mapname);
\tif (isSubStr(m, "snow") || isSubStr(m, "frost") || isSubStr(m, "winter") || isSubStr(m, "summit") || isSubStr(m, "subbase") || isSubStr(m, "derail"))
\t{
\t\treturn true;
\t}
\treturn false;
}

glitterCollectBots()
{
\tbots = [];
\tif (!isDefined(level.players))
\t{
\t\treturn bots;
\t}
\tfor (i = 0; i < level.players.size; i++)
\t{
\t\tp = level.players[i];
\t\tif (isDefined(p) && isDefined(p.glitterPersona))
\t\t{
\t\t\tbots[bots.size] = p;
\t\t}
\t}
\treturn bots;
}

glitterWatchPrematch()
{
\tlevel endon("game_ended");
\tlevel waittill("prematch_over");

\twait 1.0;

\tbots = glitterCollectBots();
\tif (bots.size == 0)
\t{
\t\treturn;
\t}

\tcat = "game_start";
\tif (glitterIsWinterMap(getDvar("mapname")))
\t{
\t\tcat = "game_start_winter";
\t}

\tused = [];
\tspoken = 0;
\tmaxSpeakers = 2;
\tif (bots.size < maxSpeakers)
\t{
\t\tmaxSpeakers = bots.size;
\t}

\tfor (attempt = 0; attempt < bots.size * 2 && spoken < maxSpeakers; attempt++)
\t{
\t\tidx = randomInt(bots.size);
\t\tif (isDefined(used[idx]))
\t\t{
\t\t\tcontinue;
\t\t}
\t\tused[idx] = true;
\t\tbot = bots[idx];
\t\tline = bot glitterPickLine(cat);
\t\tif (line == "" && cat == "game_start_winter")
\t\t{
\t\t\tline = bot glitterPickLine("game_start");
\t\t}
\t\tif (line != "")
\t\t{
\t\t\tbot glitterTrySay(line, 100, true, false);
\t\t\tspoken++;
\t\t\twait 1.5 + (randomInt(15) * 0.1);
\t\t}
\t}
}

glitterWatchGameEnd()
{
\tlevel waittill("game_ended");

\twait 1.5;

\tbots = glitterCollectBots();
\tif (bots.size == 0)
\t{
\t\treturn;
\t}

\tisTeamGame = (isDefined(level.teambased) && level.teambased);
\twinnerTeam = "";
\tisClose = false;
\ttopScore = -1;
\tsecondScore = -1;

\tif (isTeamGame)
\t{
\t\twinnerTeam = maps\\mp\\gametypes\\_gamescore::getwinningteam();
\t\tif (isDefined(game["teamScores"]) && isDefined(game["teamScores"]["allies"]) && isDefined(game["teamScores"]["axis"]))
\t\t{
\t\t\tdiff = abs(game["teamScores"]["allies"] - game["teamScores"]["axis"]);
\t\t\tif (diff <= 5)
\t\t\t{
\t\t\t\tisClose = true;
\t\t\t}
\t\t}
\t}
\telse
\t{
\t\tfor (i = 0; i < level.players.size; i++)
\t\t{
\t\t\tpl = level.players[i];
\t\t\tif (isDefined(pl) && isDefined(pl.pers) && isDefined(pl.pers["score"]))
\t\t\t{
\t\t\t\tsc = pl.pers["score"];
\t\t\t\tif (sc > topScore)
\t\t\t\t{
\t\t\t\t\tsecondScore = topScore;
\t\t\t\t\ttopScore = sc;
\t\t\t\t}
\t\t\t\telse if (sc > secondScore)
\t\t\t\t{
\t\t\t\t\tsecondScore = sc;
\t\t\t\t}
\t\t\t}
\t\t}
\t\tif (topScore >= 0 && secondScore >= 0 && (topScore - secondScore) <= 3)
\t\t{
\t\t\tisClose = true;
\t\t}
\t}

\tused = [];
\tspoken = 0;
\tfor (attempt = 0; attempt < bots.size && spoken < 3; attempt++)
\t{
\t\tidx = randomInt(bots.size);
\t\tif (isDefined(used[idx]))
\t\t{
\t\t\tcontinue;
\t\t}
\t\tused[idx] = true;
\t\tbot = bots[idx];

\t\tcat = "game_end_loss";
\t\tif (isClose)
\t\t{
\t\t\tcat = "game_end_close";
\t\t}
\t\telse if (isTeamGame)
\t\t{
\t\t\tif (isDefined(bot.pers) && isDefined(bot.pers["team"]) && bot.pers["team"] == winnerTeam)
\t\t\t{
\t\t\t\tcat = "game_end_win";
\t\t\t}
\t\t}
\t\telse if (isDefined(bot.pers) && isDefined(bot.pers["score"]) && bot.pers["score"] >= topScore)
\t\t{
\t\t\tcat = "game_end_win";
\t\t}

\t\tline = bot glitterPickLine(cat);
\t\tif (line != "")
\t\t{
\t\t\tbot glitterTrySay(line, 100, true, false);
\t\t\tspoken++;
\t\t\twait 1.0 + (randomInt(12) * 0.1);
\t\t}
\t}
}

glitterWatchNuke()
{
\tlevel endon("game_ended");

\tfor (;;)
\t{
\t\twhile (!isDefined(level.nukeincoming) && !isDefined(level.moabincoming))
\t\t{
\t\t\twait 0.5;
\t\t}

\t\tbots = glitterCollectBots();
\t\tspoken = 0;
\t\tfor (i = 0; i < bots.size && spoken < 3; i++)
\t\t{
\t\t\tbot = bots[i];
\t\t\tline = bot glitterPickLine("nuke_incoming");
\t\t\tif (line != "")
\t\t\t{
\t\t\t\tbot glitterTrySay(line, 100, true, false);
\t\t\t\tspoken++;
\t\t\t\twait 0.8 + (randomInt(10) * 0.1);
\t\t\t}
\t\t}

\t\twhile (isDefined(level.nukeincoming) || isDefined(level.moabincoming))
\t\t{
\t\t\twait 1.0;
\t\t}
\t}
}

glitterFindBotForRcon(targetKey)
{
\tfallback = undefined;
\tif (!isDefined(level.players))
\t{
\t\treturn undefined;
\t}

\tfor (i = 0; i < level.players.size; i++)
\t{
\t\tp = level.players[i];
\t\tif (!isDefined(p) || !isDefined(p.glitterPersona))
\t\t{
\t\t\tcontinue;
\t\t}
\t\tif (!isDefined(fallback))
\t\t{
\t\t\tfallback = p;
\t\t}
\t\tif (isDefined(p.name) && tolower(glitterStripColors(p.name)) == targetKey)
\t\t{
\t\t\treturn p;
\t\t}
\t\tif (isDefined(p.glitterPersonaId) && tolower(p.glitterPersonaId) == targetKey)
\t\t{
\t\t\treturn p;
\t\t}
\t}
\treturn fallback;
}

glitterWatchRconSay()
{
\tlevel endon("game_ended");

\tfor (;;)
\t{
\t\twait 0.5;
\t\traw = getDvar("glitter_say");
\t\tif (!isDefined(raw) || raw == "")
\t\t{
\t\t\tcontinue;
\t\t}

\t\tsetDvar("glitter_say", "");

\t\tparts = strTok(raw, "|");
\t\tif (parts.size < 2)
\t\t{
\t\t\tcontinue;
\t\t}

\t\ttargetKey = tolower(glitterStripColors(parts[0]));
\t\tmessage = parts[1];
\t\tfor (i = 2; i < parts.size; i++)
\t\t{
\t\t\tmessage = message + "|" + parts[i];
\t\t}

\t\tspeaker = glitterFindBotForRcon(targetKey);
\t\tif (isDefined(speaker))
\t\t{
\t\t\tspeaker sayall(message);
\t\t}
\t}
}`;
