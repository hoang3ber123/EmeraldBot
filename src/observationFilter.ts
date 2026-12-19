import type {
  BattleObservation,
  BotMode,
  MoveSlot,
  PokemonState,
  SideState,
} from "./types.js";

export interface RevealedOpponentInfo {
  revealedSpecies?: Set<string>;
  revealedAbilities?: Record<string, string>;
  revealedItems?: Record<string, string>;
  revealedMoves?: Record<string, string[]>;
}

export interface RawBattleInput extends BattleObservation {
  playerPendingAction?: unknown;
  playerInput?: unknown;
  selectedMove?: unknown;
}

function clonePokemon(mon: PokemonState): PokemonState {
  return {
    ...mon,
    types: [...mon.types],
    boosts: { ...mon.boosts },
    moves: mon.moves ? mon.moves.map((m) => ({ ...m })) : null,
  };
}

function sanitizeBlindPokemon(
  mon: PokemonState,
  revealed?: RevealedOpponentInfo
): PokemonState {
  const knownAbility = revealed?.revealedAbilities?.[mon.species] ?? null;
  const knownItem = revealed?.revealedItems?.[mon.species] ?? null;
  const knownMoveNames = revealed?.revealedMoves?.[mon.species] ?? null;

  let filteredMoves: MoveSlot[] | null = null;
  if (knownMoveNames && knownMoveNames.length > 0 && mon.moves) {
    const matched = mon.moves
      .filter((m) => knownMoveNames.includes(m.name))
      .map((m) => ({ ...m }));
    filteredMoves = matched.length > 0 ? matched : null;
  }

  return {
    species: mon.species,
    level: mon.level,
    hp: mon.hpPercent,
    maxHp: 100,
    hpPercent: mon.hpPercent,
    status: mon.status,
    types: [...mon.types],
    ability: knownAbility,
    item: knownItem,
    moves: filteredMoves,
    boosts: { ...mon.boosts },
    fainted: mon.fainted,
    isActive: mon.isActive,
  };
}

function sanitizeSide(
  side: SideState,
  mode: BotMode,
  isPlayerSide: boolean,
  revealed?: RevealedOpponentInfo
): SideState {
  if (!isPlayerSide || mode === "OPEN") {
    return {
      active: side.active ? clonePokemon(side.active) : null,
      party: side.party.map(clonePokemon),
      spikesLayers: side.spikesLayers,
      reflectTurns: side.reflectTurns,
      lightScreenTurns: side.lightScreenTurns,
      safeguardTurns: side.safeguardTurns,
      mistTurns: side.mistTurns,
    };
  }

  const active = side.active ? sanitizeBlindPokemon(side.active, revealed) : null;

  const revealedSet = revealed?.revealedSpecies;
  const visibleParty = side.party
    .filter((mon) => mon.isActive || (revealedSet ? revealedSet.has(mon.species) : false))
    .map((mon) => sanitizeBlindPokemon(mon, revealed));

  return {
    active,
    party: visibleParty,
    spikesLayers: side.spikesLayers,
    reflectTurns: side.reflectTurns,
    lightScreenTurns: side.lightScreenTurns,
    safeguardTurns: side.safeguardTurns,
    mistTurns: side.mistTurns,
  };
}

export function filterObservation(
  raw: RawBattleInput,
  mode: BotMode,
  revealed?: RevealedOpponentInfo
): BattleObservation {
  return {
    turn: raw.turn,
    mode,
    weather: raw.weather,
    forceSwitch: raw.forceSwitch,
    botSide: sanitizeSide(raw.botSide, mode, false),
    playerSide: sanitizeSide(raw.playerSide, mode, true, revealed),
    recentEvents: [...raw.recentEvents],
  };
}
