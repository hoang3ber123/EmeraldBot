import fs from "node:fs";
import path from "node:path";

const SYM_PATH = path.resolve(process.cwd(), "data/pokeemerald.sym");
const OUT_PATH = path.resolve(process.cwd(), "data/emerald_ram_offsets.json");

const TARGET_SYMBOLS = [
  "gEnemyParty",
  "gPlayerParty",
  "gSaveBlock2Ptr",
  "gBattleMons",
  "gBattleWeather",
  "gSideTimers",
  "gBattleTypeFlags",
  "gBattleOutcome",
  "gChosenActionByBattler",
  "gBattleResources",
  "gBattleStruct",
  "AI_THINKING_STRUCT",
  "gBattleMainFunc",
  "gBattleCommunication",
  "gBattlerPartyIndexes",
  "gChosenMoveByBattler",
  "gBattleResults",
  "gSpeciesInfo",
  "HandleTurnActionSelectionState",
] as const;

type SymbolName = (typeof TARGET_SYMBOLS)[number];

interface RamOffsetsFile {
  rom: string;
  configured: boolean;
  note: string;
  offsets: Record<SymbolName, string | null>;
}

function main(): void {
  const offsets: Record<SymbolName, string | null> = {
    gEnemyParty: null,
    gPlayerParty: null,
    gSaveBlock2Ptr: null,
    gBattleMons: null,
    gBattleWeather: null,
    gSideTimers: null,
    gBattleTypeFlags: null,
    gBattleOutcome: null,
    gChosenActionByBattler: null,
    gBattleResources: null,
    gBattleStruct: null,
    AI_THINKING_STRUCT: null,
    gBattleMainFunc: null,
    gBattleCommunication: null,
    gBattlerPartyIndexes: null,
    gChosenMoveByBattler: null,
    gBattleResults: null,
    gSpeciesInfo: null,
    HandleTurnActionSelectionState: null,
  };

  if (!fs.existsSync(SYM_PATH)) {
    const output: RamOffsetsFile = {
      rom: "BPEE (Pokemon Emerald US)",
      configured: false,
      note: "data/pokeemerald.sym not found. Place the pret/pokeemerald US (BPEE) pokeemerald.sym file in data/pokeemerald.sym and re-run npm run parse:symbols.",
      offsets,
    };
    fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2) + "\n", "utf8");
    console.log(`[parse:symbols] data/pokeemerald.sym not found.`);
    console.log(`[parse:symbols] Wrote unconfigured template to ${OUT_PATH} (configured: false).`);
    console.log(
      `[parse:symbols] To configure: build pret/pokeemerald (US BPEE) or place its pokeemerald.sym at data/pokeemerald.sym, then run npm run parse:symbols.`
    );
    return;
  }

  const raw = fs.readFileSync(SYM_PATH, "utf8");
  const lines = raw.split(/\r?\n/);
  const targetSet = new Set<string>(TARGET_SYMBOLS);
  let foundCount = 0;

  for (const line of lines) {
    // Typical pokeemerald.sym format: "02024744 gPlayerParty" or "02024744 l 00000258 gPlayerParty"
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) continue;

    const addrRaw = parts[0];
    const symName = parts[parts.length - 1];
    if (!targetSet.has(symName)) continue;

    if (/^[0-9a-fA-F]{8}$/.test(addrRaw)) {
      offsets[symName as SymbolName] = `0x${addrRaw.toUpperCase()}`;
      foundCount++;
    }
  }

  const configured =
    offsets.gEnemyParty !== null &&
    offsets.gPlayerParty !== null &&
    offsets.gBattleMons !== null &&
    offsets.gBattleTypeFlags !== null;

  const output: RamOffsetsFile = {
    rom: "BPEE (Pokemon Emerald US)",
    configured,
    note: configured
      ? "Parsed from data/pokeemerald.sym."
      : "Some required symbols were missing in data/pokeemerald.sym.",
    offsets,
  };

  fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2) + "\n", "utf8");
  console.log(`[parse:symbols] Parsed ${foundCount}/${TARGET_SYMBOLS.length} symbols -> ${OUT_PATH} (configured: ${configured})`);
}

main();
