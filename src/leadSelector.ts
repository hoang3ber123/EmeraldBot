import { Generations, Move } from "@smogon/calc";
import { getSmartLeadEnabled } from "./config.js";
import { calcGen3Damage, getEffectiveSpeed, normalizeId } from "./gen3Evaluator.js";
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

function safeCalcGen3Damage(
  attacker: PokemonState,
  defender: PokemonState,
  moveName: string,
  weather: WeatherType
) {
  try {
    return calcGen3Damage(attacker, defender, moveName, { weather });
  } catch {
    return { minRoll: 0, maxRoll: 0, minPercent: 0, maxPercent: 0, isPhysical: false, isKO: false, guaranteedKO: false };
  }
}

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
    if (stabType === "Ground" && normalizeId(candidate.ability) === "levitate") {
      eff = 0;
    }
    if (eff === 0) score += 45;
    else if (eff <= 0.5) score += 25;
    else if (eff >= 2) score -= 35;
  }

  // 2. Level & Speed advantage
  score += (candidate.level - playerLead.level) * 8;
  if (normalizeId(candidate.ability) === "truant") {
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
    try {
      if (new Move(gen3, move.name).category === "Status") continue;
    } catch {
      continue;
    }
    const dmg = safeCalcGen3Damage(candidate, playerLead, move.name, weather);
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
    try {
      if (new Move(gen3, pMove.name).category === "Status") continue;
    } catch {
      continue;
    }
    const pDmg = safeCalcGen3Damage(playerLead, candidate, pMove.name, weather);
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
      normalizeId(candidate.ability) === "intimidate" ||
      (candidate.moves ?? []).some((m) => m.pp > 0 && !m.disabled && supportMoves.includes(m.name));
    if (hasSpikes && oppMaxDmgOnCandidate < 35) {
      score += 28;
    } else if (hasSupport) {
      score += 18;
    }
  }

  return score;
}

const COMMON_IMMUNITY_TYPES = new Set(["Psychic", "Normal", "Fighting", "Electric", "Ground"]);

function scoreBlindLead(candidate: PokemonState): number {
  let score = 0;
  const moveNames = (candidate.moves ?? []).map((m) => m.name);
  const ab = normalizeId(candidate.ability);

  if (moveNames.includes("Spikes")) score += 40;
  if (ab === "sandstream" || ab === "drizzle" || ab === "drought") {
    score += 35;
  }
  // Intimidate is often more valuable as a mid-game switch-in in BLIND mode
  if (ab === "intimidate") score += 6;
  if (moveNames.some((m) => SETUP_MOVES.has(m))) score += 4;

  const statusMoves = ["Thunder Wave", "Will-O-Wisp", "Sleep Powder", "Spore", "Toxic"];
  if (moveNames.some((m) => statusMoves.includes(m))) {
    score += 25;
  }

  // Penalize Blind Lead if ALL attacking moves share a single commonly-immunized type
  const attackingTypes = new Set<string>();
  let strongMoveCount = 0;
  for (const m of candidate.moves ?? []) {
    if (m.pp <= 0 || m.disabled) continue;
    try {
      const info = new Move(gen3, m.name);
      if (info.category !== "Status" && info.bp > 0) {
        attackingTypes.add(info.type);
        if (info.bp >= 70) strongMoveCount++;
      }
    } catch {
      // ignore unknown moves
    }
  }
  if (attackingTypes.size === 1) {
    const onlyType = Array.from(attackingTypes)[0];
    if (COMMON_IMMUNITY_TYPES.has(onlyType)) {
      score -= 28;
    }
  } else if (attackingTypes.size >= 2 && strongMoveCount >= 2) {
    score += 8;
  }

  // Level, item, and speed utility
  score += Math.floor(candidate.level / 2);
  if (candidate.item === "Sitrus Berry" || candidate.item === "Leftovers") score += 6;
  score += Math.min(25, Math.floor(getEffectiveSpeed(candidate) / 10));

  return score;
}

const SETUP_MOVES = new Set([
  "Dragon Dance",
  "Swords Dance",
  "Calm Mind",
  "Bulk Up",
  "Curse",
  "Agility",
  "Belly Drum",
]);

const RECOVERY_MOVES = new Set([
  "Recover",
  "Softboiled",
  "Soft-Boiled",
  "Milk Drink",
  "Slack Off",
  "Synthesis",
  "Moonlight",
  "Morning Sun",
  "Rest",
]);

const LEAD_STATUS_THREATS = new Set([
  "Thunder Wave",
  "Will-O-Wisp",
  "Toxic",
  "Sleep Powder",
  "Spore",
  "Hypnosis",
  "Yawn",
  "Stun Spore",
]);

function computeAceValue(mon: PokemonState): number {
  let val = mon.level * 2.5;
  if (mon.maxHp && mon.maxHp > 0) {
    val += mon.maxHp / 25;
  }
  const moveNames = (mon.moves ?? []).filter((m) => m.pp > 0 && !m.disabled).map((m) => m.name);
  if (moveNames.some((m) => SETUP_MOVES.has(m))) val += 18;
  if (moveNames.some((m) => RECOVERY_MOVES.has(m))) val += 10;
  if (getEffectiveSpeed(mon) >= 90) val += 8;
  if (normalizeId(mon.ability) === "truant") val -= 20;
  if (mon.item === "Leftovers" || mon.item === "Sitrus Berry") val += 6;
  return val;
}

function getAceIndex(party: PokemonState[]): number {
  const alive = party
    .map((m, idx) => ({ m, idx, val: computeAceValue(m) }))
    .filter((x) => !x.m.fainted && x.m.hpPercent > 0);
  if (alive.length < 2) return -1;

  const avg = alive.reduce((s, x) => s + x.val, 0) / alive.length;
  alive.sort((a, b) => b.val - a.val);
  const top = alive[0];
  if (top.val - avg >= 5 || top.m.level > alive[1].m.level) {
    return top.idx;
  }
  return -1;
}

function scoreWholeTeamCoverage(
  candidate: PokemonState,
  playerParty: PokemonState[],
  weather: WeatherType
): number {
  const backline = playerParty.filter((m) => !m.fainted && m.hpPercent > 0 && !m.isActive);
  if (backline.length === 0) return 0;

  let hitCount = 0;
  for (const foe of backline) {
    let bestDmg = 0;
    for (const m of candidate.moves ?? []) {
      if (m.pp <= 0 || m.disabled) continue;
      if (m.name === "Explosion" || m.name === "Self-Destruct") continue;
      try {
        if (new Move(gen3, m.name).category === "Status") continue;
      } catch {
        continue;
      }
      const d = safeCalcGen3Damage(candidate, foe, m.name, weather);
      if (d.maxPercent > bestDmg) bestDmg = d.maxPercent;
    }
    if (bestDmg >= 50) hitCount++;
  }
  return Math.min(20, hitCount * 5);
}

export function selectOptimalLead(
  botParty: PokemonState[],
  playerLead: PokemonState | null,
  mode: BotMode,
  weather: WeatherType = "None",
  playerParty: PokemonState[] | null = null
): number {
  const smartLead = getSmartLeadEnabled();
  const aceIdx = smartLead ? getAceIndex(botParty) : -1;
  const aliveCount = botParty.filter((m) => !m.fainted && m.hpPercent > 0).length;

  const rawScores: { idx: number; score: number; oppThreat: number; canCleanWin: boolean }[] = [];

  for (let i = 0; i < botParty.length; i++) {
    const candidate = botParty[i];
    if (!candidate || candidate.fainted) continue;

    if (mode === "OPEN" && playerLead) {
      let score = scoreOpenLead(candidate, playerLead, weather);
      let oppMax = 0;
      let myMin = 0;
      for (const pm of playerLead.moves ?? []) {
        if (pm.pp <= 0 || pm.disabled) continue;
        try {
          if (new Move(gen3, pm.name).category === "Status") continue;
        } catch {
          continue;
        }
        const d = safeCalcGen3Damage(playerLead, candidate, pm.name, weather);
        if (d.maxPercent > oppMax) oppMax = d.maxPercent;
      }
      for (const cm of candidate.moves ?? []) {
        if (cm.pp <= 0 || cm.disabled) continue;
        if (cm.name === "Explosion" || cm.name === "Self-Destruct") continue;
        try {
          if (new Move(gen3, cm.name).category === "Status") continue;
        } catch {
          continue;
        }
        const d = safeCalcGen3Damage(candidate, playerLead, cm.name, weather);
        if (d.minPercent > myMin) myMin = d.minPercent;
      }
      const faster = getEffectiveSpeed(candidate) > getEffectiveSpeed(playerLead);
      const canCleanWin = myMin >= 100 && faster;

      if (smartLead && playerParty && playerParty.length > 1) {
        score += scoreWholeTeamCoverage(candidate, playerParty, weather);
        const hasSpikes = (candidate.moves ?? []).some((m) => m.pp > 0 && !m.disabled && m.name === "Spikes");
        if (hasSpikes && playerParty.length >= 3 && oppMax < 45) {
          score += 10;
        }
      }

      rawScores.push({ idx: i, score, oppThreat: oppMax, canCleanWin });
    } else {
      rawScores.push({
        idx: i,
        score: scoreBlindLead(candidate),
        oppThreat: 0,
        canCleanWin: false,
      });
    }
  }

  if (rawScores.length === 0) return 0;

  if (smartLead && aceIdx !== -1) {
    const hasSupportTeammate = rawScores.some(
      (x) => x.idx !== aceIdx && (mode === "BLIND" || !playerLead || x.oppThreat < 55)
    );
    if (hasSupportTeammate) {
      const aceEntry = rawScores.find((x) => x.idx === aceIdx);
      if (aceEntry) {
        if (mode === "OPEN" && playerLead) {
          const foeHasStatus = (playerLead.moves ?? []).some((m) => LEAD_STATUS_THREATS.has(m.name));
          const isDisadvantagedTeam = playerParty !== null && aliveCount < playerParty.length;
          if (!aceEntry.canCleanWin && (aceEntry.oppThreat >= 35 || foeHasStatus || isDisadvantagedTeam)) {
            aceEntry.score -= isDisadvantagedTeam || aliveCount <= 4 ? 38 : 28;
          }
        } else {
          // In BLIND mode, only preserve Ace if another teammate is a dedicated Spikes/Weather/Status lead
          const hasDedicatedSupportTeammate = botParty.some((m, idx) => {
            if (idx === aceIdx || m.fainted || m.hpPercent <= 0) return false;
            const mNames = (m.moves ?? []).map((mv) => mv.name);
            const mAb = normalizeId(m.ability);
            return (
              mNames.includes("Spikes") ||
              mAb === "sandstream" ||
              mAb === "drizzle" ||
              mAb === "drought" ||
              mNames.some((mv) => ["Thunder Wave", "Will-O-Wisp", "Sleep Powder", "Spore", "Toxic"].includes(mv))
            );
          });
          const aceMon = botParty[aceIdx];
          const moveNames = (aceMon.moves ?? []).map((m) => m.name);
          const aceAb = normalizeId(aceMon.ability);
          const isDedicatedLead =
            moveNames.includes("Spikes") ||
            aceAb === "sandstream" ||
            aceAb === "drizzle" ||
            aceAb === "drought";
          if (!isDedicatedLead && hasDedicatedSupportTeammate) {
            aceEntry.score -= aliveCount <= 4 ? 20 : 14;
          }
        }
      }
    }
  }

  let bestIndex = rawScores[0].idx;
  let bestScore = rawScores[0].score;
  for (const entry of rawScores) {
    if (entry.score > bestScore) {
      bestScore = entry.score;
      bestIndex = entry.idx;
    }
  }

  return bestIndex;
}
