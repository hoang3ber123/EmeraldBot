import { Generations, Move } from "@smogon/calc";
import { calcGen3Damage, getEffectiveSpeed } from "./gen3Evaluator.js";
import type { BotMode, PokemonState, WeatherType } from "./types.js";

const gen3 = Generations.get(3);

const GEN3_TYPE_CHART: Record<string, Record<string, number>> = {
  Normal: { Rock: 0.5, Ghost: 0, Steel: 0.5 },
  Fire: { Fire: 0.5, Water: 0.5, Grass: 2, Ice: 2, Bug: 2, Rock: 0.5, Dragon: 0.5, Steel: 2 },
  Water: { Fire: 2, Water: 0.5, Grass: 0.5, Ground: 2, Rock: 2, Dragon: 0.5 },
  Electric: { Water: 2, Electric: 0.5, Grass: 0.5, Ground: 0, Flying: 2, Dragon: 0.5 },
  Grass: { Fire: 0.5, Water: 2, Grass: 0.5, Poison: 0.5, Ground: 2, Flying: 0.5, Bug: 0.5, Rock: 2, Dragon: 0.5, Steel: 0.5 },
  Ice: { Fire: 0.5, Water: 0.5, Grass: 2, Ice: 0.5, Ground: 2, Flying: 2, Dragon: 2, Steel: 0.5 },
  Fighting: { Normal: 2, Ice: 2, Poison: 0.5, Flying: 0.5, Psychic: 0.5, Bug: 0.5, Rock: 2, Ghost: 0, Dark: 2, Steel: 2 },
  Poison: { Grass: 2, Poison: 0.5, Ground: 0.5, Rock: 0.5, Ghost: 0.5, Steel: 0 },
  Ground: { Fire: 2, Electric: 2, Grass: 0.5, Poison: 2, Flying: 0, Bug: 0.5, Rock: 2, Steel: 2 },
  Flying: { Electric: 0.5, Grass: 2, Fighting: 2, Bug: 2, Rock: 0.5, Steel: 0.5 },
  Psychic: { Fighting: 2, Poison: 2, Psychic: 0.5, Dark: 0, Steel: 0.5 },
  Bug: { Fire: 0.5, Grass: 2, Fighting: 0.5, Poison: 0.5, Flying: 0.5, Psychic: 2, Ghost: 0.5, Dark: 2, Steel: 0.5 },
  Rock: { Fire: 2, Ice: 2, Fighting: 0.5, Ground: 0.5, Flying: 2, Bug: 2, Steel: 0.5 },
  Ghost: { Normal: 0, Psychic: 2, Ghost: 2, Dark: 0.5, Steel: 0.5 },
  Dragon: { Dragon: 2, Steel: 0.5 },
  Dark: { Fighting: 0.5, Psychic: 2, Ghost: 2, Dark: 0.5, Steel: 0.5 },
  Steel: { Fire: 0.5, Water: 0.5, Electric: 0.5, Ice: 2, Rock: 2, Steel: 0.5 },
};

function getTypeEffectiveness(moveType: string, defenderTypes: string[]): number {
  let mult = 1;
  const chart = GEN3_TYPE_CHART[moveType];
  if (!chart) return 1;
  for (const defType of defenderTypes) {
    if (chart[defType] !== undefined) {
      mult *= chart[defType];
    }
  }
  return mult;
}

function scoreOpenLead(
  candidate: PokemonState,
  playerLead: PokemonState,
  weather: WeatherType
): number {
  let score = 0;

  // 1. Defensive resistance/immunity to playerLead's STABs (only count STABs playerLead actually carries if moves are known)
  let checkedTypes = playerLead.types;
  if (playerLead.moves && playerLead.moves.length > 0) {
    const attackingMoveTypes = new Set<string>();
    for (const pm of playerLead.moves) {
      if (pm.pp <= 0 || pm.disabled) continue;
      const moveObj = new Move(gen3, pm.name);
      if (moveObj.category !== "Status") {
        attackingMoveTypes.add(moveObj.type);
      }
    }
    const matchingStabs = playerLead.types.filter((t) => attackingMoveTypes.has(t));
    checkedTypes = matchingStabs;
  }

  for (const stabType of checkedTypes) {
    let eff = getTypeEffectiveness(stabType, candidate.types);
    if (stabType === "Ground" && candidate.ability === "Levitate") {
      eff = 0;
    }
    if (eff === 0) score += 45;
    else if (eff <= 0.5) score += 25;
    else if (eff >= 2) score -= 35;
  }

  // 2. Level & Speed advantage
  score += (candidate.level - playerLead.level) * 8;
  if (candidate.ability === "Truant") {
    score -= 55;
  }
  const botSpeed = getEffectiveSpeed(candidate);
  const playerSpeed = getEffectiveSpeed(playerLead);
  if (botSpeed > playerSpeed) {
    score += 20;
  } else if (playerSpeed > botSpeed) {
    score -= 10;
  }

  // 3. Offensive OHKO / 2HKO pressure & actual incoming move danger
  let bestMaxPercent = 0;
  let bestMinPercent = 0;
  for (const move of candidate.moves ?? []) {
    if (move.pp <= 0 || move.disabled) continue;
    if (move.name === "Explosion" || move.name === "Self-Destruct") continue;
    const dmg = calcGen3Damage(candidate, playerLead, move.name, { weather });
    if (dmg.maxPercent > bestMaxPercent) bestMaxPercent = dmg.maxPercent;
    if (dmg.minPercent > bestMinPercent) bestMinPercent = dmg.minPercent;
  }

  if (bestMinPercent >= 100) score += 60;
  else if (bestMaxPercent >= 100) score += 40;
  else if (bestMinPercent >= 50) score += 25;

  // 4. Actual incoming move damage check (prevents frail resists from getting 2HKO'd by coverage/Normal moves)
  let oppMaxDmgOnCandidate = 0;
  for (const pMove of playerLead.moves ?? []) {
    if (pMove.pp <= 0 || pMove.disabled) continue;
    if (pMove.name === "Explosion" || pMove.name === "Self-Destruct") continue;
    const pDmg = calcGen3Damage(playerLead, candidate, pMove.name, { weather });
    if (pDmg.maxPercent > oppMaxDmgOnCandidate) oppMaxDmgOnCandidate = pDmg.maxPercent;
  }

  if (oppMaxDmgOnCandidate >= 50 && bestMinPercent < 50) {
    score -= oppMaxDmgOnCandidate >= 70 ? 35 : 20;
  } else if (oppMaxDmgOnCandidate >= 35 && bestMinPercent < 50) {
    const oppHitsToKO = Math.ceil(100 / oppMaxDmgOnCandidate);
    const myHitsToKO = bestMaxPercent > 0 ? Math.ceil(100 / bestMaxPercent) : 99;
    if (oppHitsToKO < myHitsToKO) {
      score -= 18;
    }
  } else if (oppMaxDmgOnCandidate > 0 && oppMaxDmgOnCandidate < 45 && bestMinPercent < 50) {
    const supportMoves = [
      "Growl",
      "Charm",
      "Feather Dance",
      "Thunder Wave",
      "Will-O-Wisp",
      "Sleep Powder",
      "Spore",
      "Spikes",
    ];
    const hasSpikes = (candidate.moves ?? []).some((m) => m.pp > 0 && !m.disabled && m.name === "Spikes");
    const hasSupport =
      candidate.ability === "Intimidate" ||
      (candidate.moves ?? []).some((m) => m.pp > 0 && !m.disabled && supportMoves.includes(m.name));
    if (hasSpikes && oppMaxDmgOnCandidate < 35) {
      score += 28;
    } else if (hasSupport) {
      score += 18;
    }
  }

  return score;
}

function scoreBlindLead(candidate: PokemonState): number {
  let score = 0;
  const moveNames = (candidate.moves ?? []).map((m) => m.name);

  if (moveNames.includes("Spikes")) score += 40;
  if (
    candidate.ability === "Sand Stream" ||
    candidate.ability === "Drizzle" ||
    candidate.ability === "Drought"
  ) {
    score += 35;
  }
  if (candidate.ability === "Intimidate") score += 25;

  const statusMoves = ["Thunder Wave", "Will-O-Wisp", "Sleep Powder", "Spore", "Toxic"];
  if (moveNames.some((m) => statusMoves.includes(m))) {
    score += 25;
  }

  // Speed utility
  score += Math.min(25, Math.floor(getEffectiveSpeed(candidate) / 10));

  return score;
}

export function selectOptimalLead(
  botParty: PokemonState[],
  playerLead: PokemonState | null,
  mode: BotMode,
  weather: WeatherType = "None"
): number {
  let bestIndex = 0;
  let bestScore = -Infinity;

  for (let i = 0; i < botParty.length; i++) {
    const candidate = botParty[i];
    if (!candidate || candidate.fainted) continue;

    const score =
      mode === "OPEN" && playerLead
        ? scoreOpenLead(candidate, playerLead, weather)
        : scoreBlindLead(candidate);

    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  return bestIndex;
}
