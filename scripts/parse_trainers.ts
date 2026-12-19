import fs from "node:fs";
import path from "node:path";
import type { TrainerData, TrainerPokemon } from "../src/types.js";

const DATA_DIR = path.resolve(process.cwd(), "data");
const INPUT_HEADER = path.join(DATA_DIR, "trainer_parties.h");
const OUTPUT_JSON = path.join(DATA_DIR, "emerald_trainers.json");

const SPECIAL_SPECIES_NAMES: Record<string, string> = {
  MR_MIME: "Mr. Mime",
  MIME_JR: "Mime Jr.",
  HO_OH: "Ho-Oh",
  PORYGON2: "Porygon2",
  PORYGON_Z: "Porygon-Z",
  NIDORAN_F: "Nidoran-F",
  NIDORAN_M: "Nidoran-M",
  FARFETCHD: "Farfetch'd",
  DEOXYS: "Deoxys",
};

const SPECIAL_MOVE_NAMES: Record<string, string> = {
  SELFDESTRUCT: "Self-Destruct",
  SELF_DESTRUCT: "Self-Destruct",
  DOUBLE_EDGE: "Double-Edge",
  THUNDERPUNCH: "Thunder Punch",
  FIRE_PUNCH: "Fire Punch",
  ICE_PUNCH: "Ice Punch",
  SOFTBOILED: "Soft-Boiled",
  SOLARBEAM: "Solar Beam",
  SONICBOOM: "Sonic Boom",
  THUNDERBOLT: "Thunderbolt",
  THUNDERSHOCK: "Thunder Shock",
  DRAGONBREATH: "Dragon Breath",
  DYNAMICS_PUNCH: "Dynamic Punch",
  DYNAMICPUNCH: "Dynamic Punch",
  ANCIENTPOWER: "Ancient Power",
  EXTREMESPEED: "Extreme Speed",
  FAINT_ATTACK: "Feint Attack",
  HI_JUMP_KICK: "High Jump Kick",
  POISONPOWDER: "Poison Powder",
  SLEEP_POWDER: "Sleep Powder",
  STUN_SPORE: "Stun Spore",
  SAND_ATTACK: "Sand Attack",
  WILL_O_WISP: "Will-O-Wisp",
  X_SCISSOR: "X-Scissor",
  MUD_SLAP: "Mud-Slap",
  LOCK_ON: "Lock-On",
  VICEGRIP: "Vise Grip",
  SMELLINGSALT: "Smelling Salts",
  FEATHERDANCE: "Feather Dance",
  GRASSWHISTLE: "Grass Whistle",
  BUBBLEBEAM: "Bubble Beam",
  CONVERSION_2: "Conversion 2",
};

const SPECIAL_ITEM_NAMES: Record<string, string> = {
  NONE: "",
  SITRUS_BERRY: "Sitrus Berry",
  LUM_BERRY: "Lum Berry",
  ORAN_BERRY: "Oran Berry",
  LEFTOVERS: "Leftovers",
  CHOICE_BAND: "Choice Band",
  WHITE_HERB: "White Herb",
  QUICK_CLAW: "Quick Claw",
  SCOPE_LENS: "Scope Lens",
  BRIGHTPOWDER: "Bright Powder",
  KING_S_ROCK: "King's Rock",
  KINGS_ROCK: "King's Rock",
  SHELL_BELL: "Shell Bell",
  SALAC_BERRY: "Salac Berry",
  PETAYA_BERRY: "Petaya Berry",
  LIECHI_BERRY: "Liechi Berry",
  APICOT_BERRY: "Apicot Berry",
  GANLON_BERRY: "Ganlon Berry",
  CHESTO_BERRY: "Chesto Berry",
  PERSIM_BERRY: "Persim Berry",
  HYPER_POTION: "Hyper Potion",
};

function toTitleCaseFromSnake(raw: string): string {
  return raw
    .toLowerCase()
    .split("_")
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function normalizeSpecies(raw: string): string {
  const cleaned = raw.replace(/^SPECIES_/, "").trim().toUpperCase();
  if (SPECIAL_SPECIES_NAMES[cleaned]) {
    return SPECIAL_SPECIES_NAMES[cleaned];
  }
  return toTitleCaseFromSnake(cleaned);
}

function normalizeMove(raw: string): string {
  const cleaned = raw.replace(/^MOVE_/, "").trim().toUpperCase();
  if (cleaned === "NONE" || cleaned === "") {
    return "";
  }
  if (SPECIAL_MOVE_NAMES[cleaned]) {
    return SPECIAL_MOVE_NAMES[cleaned];
  }
  return toTitleCaseFromSnake(cleaned);
}

function normalizeItem(raw: string): string | null {
  const cleaned = raw.replace(/^ITEM_/, "").trim().toUpperCase();
  if (cleaned === "NONE" || cleaned === "") {
    return null;
  }
  if (SPECIAL_ITEM_NAMES[cleaned] !== undefined) {
    return SPECIAL_ITEM_NAMES[cleaned] || null;
  }
  return toTitleCaseFromSnake(cleaned);
}

function convertEmeraldIv(iv: number): number {
  const clamped = Math.max(0, Math.min(255, iv));
  return Math.floor((clamped * 31) / 255);
}

function parseTrainerPartiesHeader(content: string): TrainerData[] {
  const trainers: TrainerData[] = [];
  const partyRegex =
    /static\s+const\s+struct\s+TrainerMon\w+\s+(sParty_\w+)\[\]\s*=\s*\{([\s\S]*?)\};/g;

  let match: RegExpExecArray | null;
  while ((match = partyRegex.exec(content)) !== null) {
    const partyId = match[1];
    const body = match[2];
    const party: TrainerPokemon[] = [];

    const monBlocks = body.match(/\{[^{}]*\}/g) ?? [];
    for (const block of monBlocks) {
      const ivMatch = block.match(/\.iv\s*=\s*(\d+)/);
      const lvlMatch = block.match(/\.lvl\s*=\s*(\d+)/);
      const speciesMatch = block.match(/\.species\s*=\s*(SPECIES_\w+)/);
      const itemMatch = block.match(/\.heldItem\s*=\s*(ITEM_\w+)/);
      const movesMatch = block.match(/\.moves\s*=\s*\{([^}]*)\}/);

      if (!speciesMatch || !lvlMatch) {
        continue;
      }

      const rawIv = ivMatch ? Number.parseInt(ivMatch[1], 10) : 0;
      const level = Number.parseInt(lvlMatch[1], 10);
      const species = normalizeSpecies(speciesMatch[1]);
      const heldItem = itemMatch ? normalizeItem(itemMatch[1]) : null;
      const moves = movesMatch
        ? movesMatch[1]
            .split(",")
            .map((m) => normalizeMove(m))
            .filter((m) => m.length > 0)
        : [];

      party.push({
        species,
        level,
        iv: convertEmeraldIv(rawIv),
        heldItem,
        moves,
      });
    }

    if (party.length > 0) {
      const readableName = partyId
        .replace(/^sParty_/, "")
        .replace(/([a-z])([A-Z])/g, "$1 $2");
      trainers.push({
        id: partyId,
        name: readableName,
        party,
      });
    }
  }

  return trainers;
}

function getDefaultEmeraldBosses(): TrainerData[] {
  return [
    {
      id: "sParty_Wattson1",
      name: "Leader Wattson",
      party: [
        {
          species: "Voltorb",
          level: 20,
          iv: convertEmeraldIv(250),
          heldItem: null,
          moves: ["Rollout", "Spark", "Self-Destruct", "Shock Wave"],
        },
        {
          species: "Electrike",
          level: 20,
          iv: convertEmeraldIv(250),
          heldItem: null,
          moves: ["Shock Wave", "Leer", "Quick Attack", "Howl"],
        },
        {
          species: "Magneton",
          level: 22,
          iv: convertEmeraldIv(250),
          heldItem: null,
          moves: ["Supersonic", "Shock Wave", "Thunder Wave", "Sonic Boom"],
        },
        {
          species: "Manectric",
          level: 24,
          iv: convertEmeraldIv(255),
          heldItem: "Sitrus Berry",
          moves: ["Quick Attack", "Thunder Wave", "Shock Wave", "Howl"],
        },
      ],
    },
    {
      id: "sParty_Norman1",
      name: "Leader Norman",
      party: [
        {
          species: "Spinda",
          level: 27,
          iv: convertEmeraldIv(250),
          heldItem: null,
          moves: ["Teeter Dance", "Psybeam", "Facade", "Encore"],
        },
        {
          species: "Vigoroth",
          level: 27,
          iv: convertEmeraldIv(250),
          heldItem: null,
          moves: ["Slash", "Faint Attack", "Facade", "Encore"],
        },
        {
          species: "Linoone",
          level: 29,
          iv: convertEmeraldIv(250),
          heldItem: null,
          moves: ["Slash", "Belly Drum", "Facade", "Headbutt"],
        },
        {
          species: "Slaking",
          level: 31,
          iv: convertEmeraldIv(255),
          heldItem: "Sitrus Berry",
          moves: ["Counter", "Yawn", "Facade", "Faint Attack"],
        },
      ],
    },
    {
      id: "sParty_Winona1",
      name: "Leader Winona",
      party: [
        {
          species: "Swablu",
          level: 29,
          iv: convertEmeraldIv(250),
          heldItem: null,
          moves: ["Perish Song", "Mirror Move", "Safeguard", "Aerial Ace"],
        },
        {
          species: "Tropius",
          level: 29,
          iv: convertEmeraldIv(250),
          heldItem: null,
          moves: ["Sunny Day", "Aerial Ace", "Solar Beam", "Synthesis"],
        },
        {
          species: "Pelipper",
          level: 30,
          iv: convertEmeraldIv(250),
          heldItem: null,
          moves: ["Water Gun", "Supersonic", "Protect", "Aerial Ace"],
        },
        {
          species: "Skarmory",
          level: 31,
          iv: convertEmeraldIv(250),
          heldItem: null,
          moves: ["Sand Attack", "Fury Attack", "Steel Wing", "Aerial Ace"],
        },
        {
          species: "Altaria",
          level: 33,
          iv: convertEmeraldIv(255),
          heldItem: "Oran Berry",
          moves: ["Earthquake", "Dragon Breath", "Dragon Dance", "Aerial Ace"],
        },
      ],
    },
    {
      id: "sParty_Wallace",
      name: "Champion Wallace",
      party: [
        {
          species: "Wailord",
          level: 57,
          iv: convertEmeraldIv(255),
          heldItem: null,
          moves: ["Rain Dance", "Water Spout", "Double-Edge", "Blizzard"],
        },
        {
          species: "Tentacruel",
          level: 55,
          iv: convertEmeraldIv(255),
          heldItem: null,
          moves: ["Toxic", "Hydro Pump", "Sludge Bomb", "Ice Beam"],
        },
        {
          species: "Ludicolo",
          level: 56,
          iv: convertEmeraldIv(255),
          heldItem: null,
          moves: ["Giga Drain", "Surf", "Leech Seed", "Double Team"],
        },
        {
          species: "Whiscash",
          level: 56,
          iv: convertEmeraldIv(255),
          heldItem: null,
          moves: ["Earthquake", "Surf", "Amnesia", "Hyper Beam"],
        },
        {
          species: "Gyarados",
          level: 56,
          iv: convertEmeraldIv(255),
          heldItem: null,
          moves: ["Dragon Dance", "Earthquake", "Hyper Beam", "Surf"],
        },
        {
          species: "Milotic",
          level: 58,
          iv: convertEmeraldIv(255),
          heldItem: "Sitrus Berry",
          moves: ["Recover", "Surf", "Ice Beam", "Toxic"],
        },
      ],
    },
    {
      id: "sParty_Steven",
      name: "Steven Stone",
      party: [
        {
          species: "Skarmory",
          level: 77,
          iv: convertEmeraldIv(255),
          heldItem: null,
          moves: ["Toxic", "Aerial Ace", "Spikes", "Steel Wing"],
        },
        {
          species: "Claydol",
          level: 75,
          iv: convertEmeraldIv(255),
          heldItem: null,
          moves: ["Earthquake", "Ancient Power", "Reflect", "Light Screen"],
        },
        {
          species: "Aggron",
          level: 76,
          iv: convertEmeraldIv(255),
          heldItem: null,
          moves: ["Thunder", "Earthquake", "Solar Beam", "Dragon Claw"],
        },
        {
          species: "Cradily",
          level: 76,
          iv: convertEmeraldIv(255),
          heldItem: null,
          moves: ["Giga Drain", "Ancient Power", "Sludge Bomb", "Confuse Ray"],
        },
        {
          species: "Armaldo",
          level: 76,
          iv: convertEmeraldIv(255),
          heldItem: null,
          moves: ["Water Pulse", "Ancient Power", "Aerial Ace", "Slash"],
        },
        {
          species: "Metagross",
          level: 78,
          iv: convertEmeraldIv(255),
          heldItem: "Sitrus Berry",
          moves: ["Earthquake", "Psychic", "Meteor Mash", "Shadow Ball"],
        },
      ],
    },
  ];
}

function main(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  let trainers: TrainerData[];
  if (fs.existsSync(INPUT_HEADER)) {
    console.log(`[parse_trainers] Found ${INPUT_HEADER}, parsing...`);
    const content = fs.readFileSync(INPUT_HEADER, "utf-8");
    trainers = parseTrainerPartiesHeader(content);
    console.log(`[parse_trainers] Parsed ${trainers.length} trainers from trainer_parties.h.`);
  } else {
    console.log(
      `[parse_trainers] ${INPUT_HEADER} not found. Generating default Emerald boss dataset (5 trainers)...`
    );
    trainers = getDefaultEmeraldBosses();
  }

  fs.writeFileSync(OUTPUT_JSON, JSON.stringify(trainers, null, 2), "utf-8");
  console.log(`[parse_trainers] Wrote ${trainers.length} trainers to ${OUTPUT_JSON}.`);
}

main();
