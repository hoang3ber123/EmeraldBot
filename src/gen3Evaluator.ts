import { calculate, Field, Generations, Move, Pokemon, toID } from "@smogon/calc";
import { EVAL_WEIGHTS } from "./config.js";
import type {
  BattleObservation,
  PokemonState,
  StatBoosts,
  WeatherType,
} from "./types.js";

const gen3 = Generations.get(3);

export function normalizeId(val: string | null | undefined): string {
  return (val ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

const GEN3_SPECIAL_TYPES = new Set<string>([
  "Fire",
  "Water",
  "Grass",
  "Electric",
  "Ice",
  "Psychic",
  "Dragon",
  "Dark",
]);

export interface DamageCalcResult {
  minRoll: number;
  maxRoll: number;
  minPercent: number;
  maxPercent: number;
  isPhysical: boolean;
  isKO: boolean;
  guaranteedKO: boolean;
}

export interface CalcDamageOptions {
  weather?: WeatherType;
  isReflect?: boolean;
  isLightScreen?: boolean;
  isCrit?: boolean;
}

export function isGen3PhysicalType(moveType: string): boolean {
  return !GEN3_SPECIAL_TYPES.has(moveType);
}

function mapStatusToSmogon(
  status: PokemonState["status"]
): "" | "par" | "slp" | "psn" | "tox" | "brn" | "frz" {
  return status === "none" ? "" : status;
}

function toSmogonPokemon(mon: PokemonState): Pokemon {
  return new Pokemon(gen3, mon.species, {
    level: mon.level,
    ability: mon.ability ?? undefined,
    item: mon.item ?? undefined,
    status: mapStatusToSmogon(mon.status),
    boosts: {
      atk: mon.boosts.atk,
      def: mon.boosts.def,
      spa: mon.boosts.spa,
      spd: mon.boosts.spd,
      spe: mon.boosts.spe,
    },
    curHP: Math.max(1, Math.round((mon.hpPercent / 100) * 100)),
  });
}

export function calcGen3Damage(
  attacker: PokemonState,
  defender: PokemonState,
  moveName: string,
  options: CalcDamageOptions = {}
): DamageCalcResult {
  const smogonAttacker = toSmogonPokemon(attacker);
  const smogonDefender = toSmogonPokemon(defender);
  const smogonMove = new Move(gen3, moveName, {
    isCrit: options.isCrit ?? false,
  });

  // Fixed-damage Gen 3 moves
  const defenderMaxHp = smogonDefender.maxHP();
  let fixedDamage: number | null = null;
  if (moveName === "Sonic Boom") {
    fixedDamage = defender.types.includes("Ghost") ? 0 : 20;
  } else if (moveName === "Dragon Rage") {
    fixedDamage = 40;
  } else if (moveName === "Seismic Toss") {
    fixedDamage = defender.types.includes("Ghost") ? 0 : attacker.level;
  } else if (moveName === "Night Shade") {
    fixedDamage = defender.types.includes("Normal") ? 0 : attacker.level;
  }

  if (fixedDamage !== null) {
    const pct =
      defenderMaxHp > 0
        ? Number(((fixedDamage / defenderMaxHp) * 100).toFixed(2))
        : 0;
    const isKO = pct >= defender.hpPercent;
    return {
      minRoll: fixedDamage,
      maxRoll: fixedDamage,
      minPercent: pct,
      maxPercent: pct,
      isPhysical: isGen3PhysicalType(smogonMove.type),
      isKO,
      guaranteedKO: isKO,
    };
  }

  const field = new Field({
    weather:
      options.weather && options.weather !== "None"
        ? options.weather
        : undefined,
    defenderSide: {
      isReflect: options.isReflect ?? false,
      isLightScreen: options.isLightScreen ?? false,
    },
  });

  const result = calculate(gen3, smogonAttacker, smogonDefender, smogonMove, field);
  const isPhysical = isGen3PhysicalType(smogonMove.type);

  const rawRange = result.range();
  const minRoll = rawRange[0];
  const maxRoll = rawRange[1];

  const minPercent =
    defenderMaxHp > 0
      ? Number(((minRoll / defenderMaxHp) * 100).toFixed(2))
      : 0;
  const maxPercent =
    defenderMaxHp > 0
      ? Number(((maxRoll / defenderMaxHp) * 100).toFixed(2))
      : 0;

  const currentDefenderHp = defender.hpPercent;
  const isKO = maxPercent >= currentDefenderHp;
  const guaranteedKO = minPercent >= currentDefenderHp;

  return {
    minRoll,
    maxRoll,
    minPercent,
    maxPercent,
    isPhysical,
    isKO,
    guaranteedKO,
  };
}

export function getBoostMultiplier(stage: number): number {
  const clamped = Math.max(-6, Math.min(6, stage));
  if (clamped >= 0) {
    return (2 + clamped) / 2;
  }
  return 2 / (2 - clamped);
}

export function getEffectiveSpeed(
  mon: PokemonState,
  baseSpeedOverride?: number
): number {
  const speciesData = gen3.species.get(toID(mon.species));
  const baseSpe = baseSpeedOverride ?? speciesData?.baseStats.spe ?? 80;
  // Standard neutral nature, 31 IV, 0 EV approximation when exact stats aren't given
  const rawStat = Math.floor(((2 * baseSpe + 31) * mon.level) / 100) + 5;
  let speed = Math.floor(rawStat * getBoostMultiplier(mon.boosts.spe));
  if (mon.status === "par") {
    speed = Math.floor(speed * 0.25);
  }
  return Math.max(1, speed);
}

export function calcSpikesDamagePercent(
  mon: PokemonState,
  layers: number
): number {
  if (layers <= 0) {
    return 0;
  }
  if (mon.types.includes("Flying") || normalizeId(mon.ability) === "levitate") {
    return 0;
  }
  if (layers === 1) {
    return 12.5;
  }
  if (layers === 2) {
    return 16.67;
  }
  return 25;
}

function sumBoosts(boosts: StatBoosts): number {
  return boosts.atk + boosts.def + boosts.spa + boosts.spd + boosts.spe;
}

export function evaluateBoardState(obs: BattleObservation): number {
  let score = 0;

  // 1. HP% difference across parties
  const botTotalHp = obs.botSide.party.reduce(
    (sum, m) => sum + (m.fainted ? 0 : m.hpPercent),
    0
  );
  const playerTotalHp = obs.playerSide.party.reduce(
    (sum, m) => sum + (m.fainted ? 0 : m.hpPercent),
    0
  );
  score += (botTotalHp - playerTotalHp) * EVAL_WEIGHTS.hpPercentDiff;

  // 2. Alive count difference
  const botAlive = obs.botSide.party.filter((m) => !m.fainted).length;
  const playerAlive = obs.playerSide.party.filter((m) => !m.fainted).length;
  score += (botAlive - playerAlive) * EVAL_WEIGHTS.aliveCountDiff;

  // 3. Active matchup: Speed advantage & Stat boosts
  const botActive = obs.botSide.active;
  const playerActive = obs.playerSide.active;
  if (botActive && playerActive && !botActive.fainted && !playerActive.fainted) {
    const botSpeed = getEffectiveSpeed(botActive);
    const playerSpeed = getEffectiveSpeed(playerActive);
    if (botSpeed > playerSpeed) {
      score += EVAL_WEIGHTS.speedAdvantage;
    } else if (playerSpeed > botSpeed) {
      score -= EVAL_WEIGHTS.speedAdvantage;
    }

    score +=
      (sumBoosts(botActive.boosts) - sumBoosts(playerActive.boosts)) *
      EVAL_WEIGHTS.statBoostDiff;
  }

  // 4. Spikes penalty
  score -= obs.botSide.spikesLayers * EVAL_WEIGHTS.spikesLayerPenalty;
  score += obs.playerSide.spikesLayers * EVAL_WEIGHTS.spikesLayerPenalty;

  // 5. Status penalty
  const botStatusCount = obs.botSide.party.filter(
    (m) => !m.fainted && m.status !== "none"
  ).length;
  const playerStatusCount = obs.playerSide.party.filter(
    (m) => !m.fainted && m.status !== "none"
  ).length;
  score -= botStatusCount * EVAL_WEIGHTS.statusPenalty;
  score += playerStatusCount * EVAL_WEIGHTS.statusPenalty;

  return Number(score.toFixed(2));
}
