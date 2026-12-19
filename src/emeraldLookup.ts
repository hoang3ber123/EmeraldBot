import fs from "node:fs";
import path from "node:path";
import { Generations, toID } from "@smogon/calc";
import type { BattleObservation, MoveSlot, PokemonState, SideState } from "./types.js";

interface EmeraldIdTables {
  species: Record<string, string>;
  moves: Record<string, string>;
  abilities: Record<string, string>;
  items: Record<string, string>;
  selfTargetMoves: string[];
}

const gen3 = Generations.get(3);

function loadIdTables(): EmeraldIdTables {
  const filePath = path.resolve(process.cwd(), "data/emerald_ids.json");
  if (!fs.existsSync(filePath)) {
    return { species: {}, moves: {}, abilities: {}, items: {}, selfTargetMoves: [] };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw) as EmeraldIdTables;
}

const TABLES = loadIdTables();
const SELF_TARGET_SET = new Set<string>(TABLES.selfTargetMoves);

function extractNumericSuffix(value: string, prefix: string): string | null {
  if (!value.startsWith(prefix)) return null;
  const idPart = value.slice(prefix.length).trim();
  return /^\d+$/.test(idPart) ? idPart : null;
}

export function resolveSpeciesName(raw: string): string {
  const id = extractNumericSuffix(raw, "Species:");
  if (id !== null) {
    const mapped = TABLES.species[id];
    if (mapped) return mapped;
  }

  const smogonHit = gen3.species.get(toID(raw));
  if (smogonHit) return smogonHit.name;

  // Fallback to a valid Gen 3 species so @smogon/calc never throws
  console.warn(`[EmeraldLookup] Unknown species "${raw}", falling back to Bulbasaur.`);
  return "Bulbasaur";
}

export function resolveMoveName(raw: string): string | null {
  const id = extractNumericSuffix(raw, "Move:");
  if (id !== null) {
    if (id === "0") return null;
    const mapped = TABLES.moves[id];
    if (mapped) return mapped;
    console.warn(`[EmeraldLookup] Unknown move ID "${raw}", skipping.`);
    return null;
  }

  const smogonHit = gen3.moves.get(toID(raw));
  if (smogonHit) return smogonHit.name;

  console.warn(`[EmeraldLookup] Unknown move "${raw}", skipping.`);
  return null;
}

export function resolveAbilityName(raw: string | null): string | null {
  if (!raw) return null;
  const id = extractNumericSuffix(raw, "Ability:");
  if (id !== null) {
    if (id === "0") return null;
    return TABLES.abilities[id] ?? null;
  }
  const smogonHit = gen3.abilities.get(toID(raw));
  return smogonHit ? smogonHit.name : null;
}

export function resolveItemName(raw: string | null): string | null {
  if (!raw) return null;
  const id = extractNumericSuffix(raw, "Item:");
  if (id !== null) {
    if (id === "0") return null;
    return TABLES.items[id] ?? null;
  }
  const smogonHit = gen3.items.get(toID(raw));
  return smogonHit ? smogonHit.name : null;
}

export function isSelfTargetMove(moveName: string): boolean {
  return SELF_TARGET_SET.has(moveName);
}

function resolveMovesList(moves: MoveSlot[] | null): MoveSlot[] | null {
  if (moves === null) return null;
  const resolved: MoveSlot[] = [];
  for (const m of moves) {
    const name = resolveMoveName(m.name);
    if (name) {
      resolved.push({
        name,
        pp: m.pp,
        maxPp: m.maxPp,
        disabled: m.disabled,
      });
    }
  }
  return resolved;
}

export function sanitizePokemonState(mon: PokemonState): PokemonState {
  const species = resolveSpeciesName(mon.species);
  const specData = gen3.species.get(toID(species));
  const resolvedTypes =
    mon.types && mon.types.length > 0 && mon.types[0] !== "Unknown"
      ? [...mon.types]
      : specData
        ? [...specData.types]
        : ["Normal"];

  return {
    ...mon,
    species,
    types: resolvedTypes,
    ability: resolveAbilityName(mon.ability),
    item: resolveItemName(mon.item),
    moves: resolveMovesList(mon.moves),
    boosts: { ...mon.boosts },
  };
}

function sanitizeSideState(side: SideState): SideState {
  return {
    ...side,
    active: side.active ? sanitizePokemonState(side.active) : null,
    party: side.party.map(sanitizePokemonState),
  };
}

export function sanitizeObservation(obs: BattleObservation): BattleObservation {
  return {
    ...obs,
    botSide: sanitizeSideState(obs.botSide),
    playerSide: sanitizeSideState(obs.playerSide),
    recentEvents: [...obs.recentEvents],
  };
}
