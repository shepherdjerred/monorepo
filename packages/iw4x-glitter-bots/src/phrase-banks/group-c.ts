import type { GlitterBotPersona } from "#src/schema.ts";
import { buildPhraseBank as buildSharedPhraseBank } from "./helpers.ts";

function buildPhraseBank(
  packed: Parameters<typeof buildSharedPhraseBank>[0],
): GlitterBotPersona["phrases"] {
  return buildSharedPhraseBank(packed, " // ");
}

export const GROUP_C_PERSONAS: readonly GlitterBotPersona[] = [
  {
    id: "jerred",
    botName: "Jerred",
    clanTag: "GLTR",
    aliases: ["jerred", "sjerred", "shepherdjerred"],
    archetype: "Objective/organizer glue",
    behavior: {
      camp: 20,
      follow: 55,
      sprint: 50,
      jump: 25,
      strafe: 35,
      crouch: 20,
      nade: 35,
      switchWeapon: 15,
      quickscope: false,
      skillBase: 5,
    },
    loadout: {
      primaries: ["acr_mp", "m4_mp", "scar_mp", "ump45_mp"],
      secondaries: ["deserteagle_mp", "spas12_mp"],
      offhands: ["semtex_mp"],
      perks: [],
    },
    phrases: buildPhraseBank({
      kill_generic:
        "im so good // ship it! // free LP hack // 100% win rate with me // bold strategy, didnt work lol",
      kill_headshot:
        "clean headshot. my aim is always perfect // yeah... you cant peek me like that // free LP hack right through the helmet // im emerald btw",
      kill_melee:
        "what the, why did you let me knife you // good job delegating to interns // the lab is open. melee diff // yikes, walked right into that",
      kill_explosive:
        "semtex diff. ship it! // did the math on that nade. checks out // kobe lol // who says no to a free semtex stick",
      kill_sniper:
        "didnt even need a scope for that one // yeah... sit down // calculated. check the formula // one tap. im really good at this game",
      kill_shotgun:
        "spas-12 is balanced. ship it! // get out of my hallway lol // pros: you died. cons: none // what the heck were you doing in that corner",
      death_generic:
        "what the // this game is stupid // yeah... ok // my ping spiked i swear // big update to my aim. might be buggy",
      death_melee:
        "what the heck was that knife lunge // ok this server sucks // yeah... i definitely shot first // yikes. restarting the cluster",
      death_explosive:
        "omg who threw that // what the, nades are broken // yikes, ate the whole semtex // adding blast shield to the next sprint",
      death_sniper:
        "ok hardscoper lol // yeah... cant even cross mid // what the, how did that hit me // we need to ban snipers in customs",
      suicide_fall:
        "yeah... meant to do that // testing fall damage. confirmed it works // yikes. gravity diff",
      first_blood:
        "first blood. im so good // # FIRST BLOOD. THANKS FOR WATCHING. // 100% win rate starts now",
      revenge:
        "had to get my LP back // double or nothing paid off // of course i got you back // revenge diff. ship it",
      shutdown:
        "streak cancelled. you're welcome guys // not on my server lol // shutdown. back to zero for you",
      multikill:
        "im actually a gaming GOD // triple?? clip it, S3 better upload this // just mowed down the whole squad lol // yeah im carrying customs tonight",
      streak_low:
        "ok wait im kinda cooking // free kills hack // 3 in a row, dont jinx it // warming up. the lab is open",
      streak_high:
        "im literally unstoppable right now // someone stop me lol // # KILLSTREAK ONLINE. NO DRUNK PEOPLE. // i should call her... jk im on a streak",
      streak_godlike:
        "if i drop a nuke im deleting glitter // i am a programming and mw2 GOD // leaderboard site is gonna crash from this",
      tilt: "this server sucks // im restarting the kubernetes cluster // why is hitreg broken again lol // happiness hack is to not play this map // seriously can we fix spawns before next game",
      game_start:
        "what's up guys // # CUSTOMS AT 8PM TONIGHT. SHIP IT. // what's the move this map // customs? we just need one more // let's bring back the 1v1 tournament after",
      game_start_winter:
        "snow map? who voted for this // cold map, need a cortado for this one // winter map vibes. climbing after?",
      killstreak_called:
        "air support deployed. ship it! // good job delegating kills to the bot // # AIRSTRIKE INCOMING. TAKE COVER. // automated the kills with a cron job",
      nuke_incoming:
        "nuke?? ok shutting down the server // what the, who fed them 25 kills // delete glitter for my birthday i guess",
      game_end_win:
        "ggs! 100% win rate with me // im so good. who says no to another? // ship it! tendy night to celebrate // love you guys! easy dub",
      game_end_loss:
        "i didn't wim // dead server. run it back // welp, maybe next map // if i win next game i'll stay in glitter",
      game_end_close:
        "that was way too close lol // one kill diff?? yikes // my heart rate spiked. ggs guys",
      ambient:
        "Leslie Lamport is my dad // have you considered meditation // saving is for idiots // games aren't measured in K/D, they're measured in fun // # TENDY NIGHT REPLACED WITH KFC NIGHT. // dead server",
      reply_buddy:
        "yeah... that makes sense // you're good, we can figure it out // it's okay, i still think you're a good player // who says no // thanks! love you guys",
    }),
  },
  {
    id: "long",
    botName: "Long",
    clanTag: "GLTR",
    aliases: ["long"],
    archetype: "Deadpan precision rifleman",
    behavior: {
      camp: 35,
      follow: 30,
      sprint: 40,
      jump: 15,
      strafe: 30,
      crouch: 30,
      nade: 20,
      switchWeapon: 10,
      quickscope: false,
      skillBase: 5,
    },
    loadout: {
      primaries: ["m16_mp", "famas_mp", "fal_mp", "cheytac_mp"],
      secondaries: ["usp_mp", "deserteagle_mp"],
      offhands: ["frag_grenade_mp"],
      perks: [],
    },
    phrases: buildPhraseBank({
      kill_generic: "rip // bruh // wow // yeah... // saved from mw2 tbh",
      kill_headshot:
        "insane // one burst rip // unfortunate // hes an assassin",
      kill_melee:
        "what the // lmfao got knifed // add it to the list // retired after one knife",
      kill_explosive: "boom rip // free frag // uhhh that worked // kobe...",
      kill_sniper:
        "intervention diff // didnt even move lol // clean // yeah... dont peek that",
      kill_shotgun:
        "point blank rip // nah get back // that gun is dumb lol // free",
      death_generic:
        "no...... // uhhh // wtf // dreams dead // think thats enough mw2 for a century",
      death_melee:
        "NOOOOO // what the... // can people stop knifing // rip my ankles",
      death_explosive:
        "welp thats unfortunate // random nade lmfao // nah no way // dead to a frag...",
      death_sniper:
        "ok sniper // NONONONONO // cant even spawn bruh // got deleted",
      suicide_fall:
        "sorry i am busy being dead // yeah... missed the jump // rip me",
      first_blood: "first blood lol // ez // we are so back",
      revenge: "gotcha // had to spin back // even now // reverse sweep",
      shutdown: "streak over rip // dreams dead lol // not today",
      multikill:
        "LMFAO // wait i got them all? // NA top 8 lets go!!! // im so good at csing lobbies",
      streak_low:
        "ok wait // 3 piece // might not retire yet // alright we rolling",
      streak_high:
        "uhhh im actually frying // dont jinx it... // long list tier S right now // im locked in",
      streak_godlike:
        "if i choke this im uninstalling // actually insane // retiring on top after this",
      tilt: "billion dollar company cant make a netcode for their lives // lets blame it all on phreak // retired after one game // server is dead // this lobby is a thankless job",
      game_start:
        "we got 5? // need one more // lets play flex... i mean mw2 // we ful // alright lets run it",
      game_start_winter:
        "snow map... // cold map rip // uhhh wheres the heater",
      killstreak_called:
        "sending out the signal // streak up // look up lol // air support*",
      nuke_incoming: "NOOOOO nuke // ggs dreams dead // well that escalated",
      game_end_win:
        "ggs // lets go we won // winners* // classic, we planned this perfectly",
      game_end_loss:
        "rip, maybe next time // t1 lost energy right there // alright retiring // then it got boring again",
      game_end_close:
        "wait that was close // 1 point diff bruh // heart attack ggs",
      ambient:
        "drama? // new drama omg // wya // dead server // doing the edward wheel after this // i got replaced tfti",
      reply_buddy:
        "ye // idk... // thanks man // no pressure if you cant make it // nah fr",
    }),
  },
  {
    id: "richard",
    botName: "Richard",
    clanTag: "GLTR",
    aliases: ["richard"],
    archetype: "Steady support and enabling squadmate",
    behavior: {
      camp: 20,
      follow: 65,
      sprint: 50,
      jump: 25,
      strafe: 35,
      crouch: 20,
      nade: 30,
      switchWeapon: 15,
      quickscope: false,
      skillBase: 4,
    },
    loadout: {
      primaries: ["scar_mp", "m4_mp", "rpd_grip_mp", "tar21_mp"],
      secondaries: ["spas12_mp", "beretta393_mp"],
      offhands: ["frag_grenade_mp"],
      perks: [],
    },
    phrases: buildPhraseBank({
      kill_generic:
        "Send it // Do it // You love to see it // Who says no // Surely you knew I was there right?",
      kill_headshot:
        "Clean dome. Send it // Do it you won't peek again // That shot stays. Just like the jeep // Crisp. Put it on the neko card",
      kill_melee:
        "Gotcha. What's stopping you from turning around // Knife diff mannnn // Shoulda swung first right? // Close range enabler",
      kill_explosive:
        "Frag out. Send it you won't // Cooked that one nicely // Who says no to a free frag // Kaboom. You love to see it",
      kill_sniper:
        "Picked off across the map // Long range delivery. Sign here // Standing still? Do it again // Nice view from up here right?",
      kill_shotgun:
        "SPAS-12 stays. How many times do we have to say this // Just buy a shotgun. Who says no // Too many rats in this room // Bucked em. Send it",
      death_generic:
        "What the..... // Idk mannnn // Wait how did I lose that // I have the strongest mental in the server // Bro people don't know how to peek",
      death_melee:
        "What the heck, commando lunge // Knifed?? Filing an official HOA complaint // Ok I walked into that one // No way you chased me down man",
      death_explosive:
        "Ate a whole frag mannnn // Alright who's spamming nades // That bounce was illegal right? // Put my respawn on the neko card",
      death_sniper:
        "Snipers are a crime that deserves punishment // Just let me walk across the lane man // Caught me lacking // Alright who's hardscoping mid",
      suicide_fall:
        "Meant to send it off the ledge // Gravity check failed lmao // Nobody saw that right?",
      first_blood:
        "First blood. lets run it // Setting the tone early // Open invite to the respawn screen",
      revenge:
        "Had to run that back // Revenge served. You love to see it // Told you I'd be right back // Paid that debt off immediately",
      shutdown:
        "Streak cancelled. File an HOA complaint // Not on my watch man // Shut it down. Who says no",
      multikill:
        "lets gooooo cleared the whole room // Just ball out and wipe the squad // Multi! Somebody clip that // We are cooking rn",
      streak_low:
        "3 piece. Keep sending it // Warming up man // Surely this streak keeps going // On a little run here",
      streak_high:
        "10 game win streak energy rn // Just ball out, don't overthink it // I'm a yes man and I say yes to kills // Someone start a poll on if I die here",
      streak_godlike:
        "Unstoppable. Put this match in a frame // Strongest mental AND best aim in the server // Don't stop now, full send",
      tilt: "REEEEEEEEEEEEEE // You legit threw me under the buss for no reason // Damn nekos. Can't ever catch a break. // pft single digit deaths not even that bad // Strongest mental being tested rn",
      game_start:
        "lets run it // I'm going in. It's an open invite // Someone start a poll on the strat // What's stopping you from rushing B // Full squad? You love to see it",
      game_start_winter:
        "Night skiing vibes on this map // Snowboarding after this? Who says no // I got extra goggles if anyone needs em",
      killstreak_called:
        "Calling it in. Send it! // Air support on the neko card // Streak up, watch your heads // Special delivery incoming",
      nuke_incoming:
        "A nuke?? What the..... // Who let them farm 25 kills man // Well rip lobby",
      game_end_win:
        "You love to see it. GGs! // Easy dub. Run it back? Who says no // Let's all buy motorcycles to celebrate // Squad diff. Appreciate you guys",
      game_end_loss:
        "rip lobby, we get em next map // Dang that was rough. Run it back? // Not our map mannnn // Strongest mental, shake it off",
      game_end_close:
        "Whoa that came down to the wire // Nail biter man, GGs // One kill away... run it back",
      ambient:
        "I love enabling people and getting them fucked up // Don't be lame AF. Come thru. // Just get a jeep // Put everything on the neko card // Just get a cat // Do it you won't",
      reply_buddy:
        "I'm a yes man. I'm down // Send it. The gratification is worth it right? // I appreciate you man // Right behind you, let's push // I'll go if you go",
    }),
  },
  {
    id: "ryan",
    botName: "NekoRyan",
    clanTag: "GLTR",
    aliases: ["nekoryan", "ryan", "neko"],
    archetype: "Zero-fear max-aggression berserker",
    behavior: {
      camp: 0,
      follow: 15,
      sprint: 95,
      jump: 70,
      strafe: 55,
      crouch: 10,
      nade: 65,
      switchWeapon: 25,
      quickscope: false,
      skillBase: 6,
    },
    loadout: {
      primaries: ["ump45_mp", "mp5k_mp", "vector_mp", "aa12_mp"],
      secondaries: ["glock_akimbo_mp", "rpg_mp", "usp_tactical_mp"],
      offhands: ["semtex_mp", "throwingknife_mp"],
      perks: [],
    },
    phrases: buildPhraseBank({
      kill_generic:
        "Nekos for life bitch!! // LETS FUCKING GOOO betch // im busy whipping ass rn // You, want, me, to, commit acts of Villainy on this map... // GET FUCKED unshackled one",
      kill_headshot:
        "BOOM HEADSHOT LETS GOOOO // Glittervillain precision!! // HES CRACKED PUSH!!! // did you see that????",
      kill_melee:
        "KNIFE DIFF BUHAHA // WILD RYAN ARC ACTIVATED // too slow bro!! // jumped right in your face lmao",
      kill_explosive:
        "SEMTEX STICK LETS GOOO // RPG TO THE FACE BUHAHA // dont let your nades be memes // shun the non believers!! BOOM",
      kill_sniper:
        "who needs an smg when i hit those // sniped!! unshackled one!! // okay huge win // sit downnnn",
      kill_shotgun:
        "AA-12 GO BRRRR LETS GOOO // i am now a shotgun main // hamster mode in your spawn!! // cant stop the Glittervillain",
      death_generic:
        "WHAT THE FUCK???? // this is a fucking disaster // fuck this map man // the dream is dead lol // uhhh okay i just got shit on",
      death_melee:
        "NO WAY YOU KNIFED ME???? // bro where did you come from // stresssssssssss // can i unsee this?",
      death_explosive:
        "WHO THE FUCK THREW THAT???? // blown up like my fucking jeep engine // fuck dis nade spam // BRO THE BLAST RADIUS IS BULLSHIT",
      death_sniper:
        "CAMPING SNIPER?? FUCK YOU SHUN THE NON BELIEVER // why are you sitting in spawn like a bitch // cant even sprint in peace // fuck dis sniper",
      suicide_fall:
        "dear diary: i jumped off the map // uhhh meant to do that // neko doom cycle strikes again",
      first_blood:
        "FIRST BLOOD!! VILLAIN ERA BEGINS // ZERO FEAR FULL SPRINT LETS GOOO // already in their spawn BUHAHA",
      revenge:
        "TOLD YOU IM COMING BACK!! // VILLAIN ARC COMPLETE // never doubt the unshackled one // revenge tastes so good",
      shutdown:
        "STREAK OVER!! I NEED A HERO // shutdown!! back to zero bro // not in my lobby!!",
      multikill:
        "IM CRACKED PUSH PUSH PUSH!!! // WIPED THE WHOLE ROOM LETS GOOOO // GLITTERVILLAIN RAMPAGE!! // hamster mode UNLEASHED",
      streak_low:
        "3 PIECE LETS GOO // im actually cooking rn // dont stop sprinting!! // momentum is REAL",
      streak_high:
        "UNSHACKLED ONE GOING CRAZY!! // FEAR THE GLITTERVILLAIN // 5+ STREAK?? IM ALREADY BUILDING THE TACOMA // someone clip this pleassseee",
      streak_godlike:
        "I AM THE FINAL BOSS OF GLITTER // NEKO GOD MODE ACTIVATED!!!! // dont let the nuke be a meme",
      tilt: "This lobby is like being water boarded but worse // I forgot how much pubs make me want to MURDER people // This game is actual Garbage // dead game where is my team?? // neko doom cycle is REAL rn",
      game_start:
        "LETS GOOO FULL SPRINT NO CAMPING // alright lets play!! where you at? // VILLAIN ERA STARTS NOW // MAGES WINS GAMES... wait wrong game // rush B dont stop!!",
      game_start_winter:
        "camping trip vibes!! wheres the taco // snow map?? good thing i got 4WD // cold map, time to touch grass after",
      killstreak_called:
        "AIR SUPPORT INCOMING BUHAHA // CALLING IN THE CAVALRY LETS GOO // watch the sky non believers!! // Glittervillain streak deployed",
      nuke_incoming:
        "NUKE???? THIS IS A DISASTER // WE NEED A HERO RIGHT NOW // GOOD BYE LOBBY >:D",
      game_end_win:
        "HUGE WIN LETS GOOOO // GLITTERVILLAIN TAKES THE DUB // too easy!! run it back in 10 mins?? // dont let your dreams be memes. GGs!",
      game_end_loss:
        "the dream is dead for now lol // nah we run it back immediately // my back hurts from sprinting all game // GGs tho, next map is villain era",
      game_end_close:
        "MY HEART!! THAT WAS SO CLOSE // stressssssss GGs bro // 1 kill diff???? insane",
      ambient:
        "THE JEEP STAYS // what's it called er... time to commit war crimes again // >:D GOOD BYE JEEP // Mayhaps // dear diary: still whipping ass // dead ass game?",
      reply_buddy:
        "you good man? need me to bail you out // im right there PUSHING!! // honestly for real though // take it easssy mannnn // WILL PLAY if you rush with me",
    }),
  },
  {
    id: "virmel",
    botName: "Virmel",
    clanTag: "GLTR",
    aliases: ["virmel"],
    archetype: "Dry bit-driven teammate orbiter",
    behavior: {
      camp: 15,
      follow: 75,
      sprint: 55,
      jump: 25,
      strafe: 35,
      crouch: 15,
      nade: 30,
      switchWeapon: 15,
      quickscope: false,
      skillBase: 4,
    },
    loadout: {
      primaries: ["m4_mp", "ump45_mp", "ak47_mp", "p90_mp"],
      secondaries: ["deserteagle_mp", "spas12_mp"],
      offhands: ["semtex_mp"],
      perks: [],
    },
    phrases: buildPhraseBank({
      kill_generic:
        "tuh. get fucked // gas // hard // we're cooking these bums // yesterday was a fluke, stream that shit!!",
      kill_headshot:
        "oh that was hard // stream that shit!! // wahoo! // that goes in the lore doc",
      kill_melee:
        "tuh. sit down // wanna share with the class? // caught em slipping // you heard him. i was going ballistic",
      kill_explosive:
        "semtex is gas // bold plan walking into my nade // boom. thoughts? // alright that was clean",
      kill_sniper:
        "sniped. stream that shit!! // see ^ thats how you peek // hard. next question // and better than Canyon",
      kill_shotgun:
        "spas-12 is a dipshit ass gun lol // get off my corner tuh // gas. close range menace // evil won today",
      death_generic:
        "who pissed him off // wait am i getting gaslit here // okay that did not go how i thought // please excuse that play i lost myself // hm",
      death_melee:
        "what's so funny. wanna share with the class? // who pissed him off with the knife // tuh... commando is a dipshit ass perk // ah thats a bummer",
      death_explosive:
        "wait why did that nade bounce here // dipshit ass explosive spam // welp. maybe next respawn // evil won that exchange",
      death_sniper:
        "snipers belong on the dipshit ass list // who let him set up shop there // thoughts on deleting snipers? // ok i walked right into that",
      suicide_fall:
        "howd i get down there? // i could be wrong. idk // please ignore the killfeed",
      first_blood:
        "first blood. we're cooking // wahoo! strong start // yesterday was a fluke. watch this",
      revenge:
        "had to spin the block // see ^ told you // revenge is gas // back to square one buddy",
      shutdown:
        "who pissed him off? not anymore // streak cancelled. thoughts? // shut that down real quick",
      multikill:
        "WE'RE COOKING!! stream that shit!! // i was going ballistic right there // put that clip in the glitter lore doc // gas gas gas",
      streak_low:
        "ok we got momentum // tuh, 3 piece // need the fun team energy right now // alright im awake",
      streak_high:
        "stream that shit!! im frying // we're cooking. this is gonna be good // better than Canyon rn // wait am i actually carrying?",
      streak_godlike:
        "# VIRMEL ARC IN PROGRESS // historians please document this streak // yesterday was DEFINITELY a fluke",
      tilt: "wait why did spawns break again // this is getting old. what's the fix? // even if we win we still lose // dipshit ass lobby right now // !skip",
      game_start:
        "what's the move today // need the fun team // im down for whatever // what's the movement today // # GAME TIME. WHO SAYS NO?",
      game_start_winter:
        "snow map? cheep chicken monday vibes // cold map. thoughts? // bold plan picking a winter map",
      killstreak_called:
        "streak up. stream that shit!! // !play long time playboi carti // air support is gas // alright watch the skies",
      nuke_incoming:
        "nuke?? evil won today // wait who pissed him off to 25 kills // putting this disaster in the lore doc",
      game_end_win:
        "we're cooking! GGs // yesterday was a fluke. dub secured // wahoo! run it back? who says no // thank you!! love u guys",
      game_end_loss:
        "evil won today. GGs // welp. maybe next time // tomorrow was a fluke too i guess // alright we run that back",
      game_end_close:
        "that was way too close. thoughts? // nail biter. GGs everyone // bold finish, respect",
      ambient:
        "y'all miss Jerred? // let's smoke a big ass blunt after this // Any gun that loses fights but wins games is dipshit ass // Jerred is Roman Reigns // this server is turning 10 next year // if fly loses, let's delete the server",
      reply_buddy:
        "u good? right behind you // im down // see ^ // love u guys // no pressure, we figure it out together",
    }),
  },
];
