import { calcGen3Damage, getEffectiveSpeed } from "./gen3Evaluator.js";
import type { BattleObservation, PokemonState, WeatherType } from "./types.js";

export const FEATURE_NAMES = [
  "bot_active_hp",
  "player_active_hp",
  "bot_avg_alive_hp",
  "player_avg_alive_hp",
  "bot_alive_ratio",
  "player_alive_ratio",
  "bot_atk_stage",
  "bot_def_stage",
  "bot_spa_stage",
  "bot_spd_stage",
  "bot_spe_stage",
  "player_atk_stage",
  "player_def_stage",
  "player_spa_stage",
  "player_spd_stage",
  "player_spe_stage",
  "bot_status_par",
  "bot_status_brn",
  "bot_status_tox",
  "bot_status_psn",
  "bot_status_slp",
  "bot_status_frz",
  "player_status_par",
  "player_status_brn",
  "player_status_tox",
  "player_status_psn",
  "player_status_slp",
  "player_status_frz",
  "bot_spikes",
  "player_spikes",
  "bot_screens",
  "player_screens",
  "weather_sun",
  "weather_rain",
  "weather_sand",
  "speed_advantage",
  "bot_best_dmg_norm",
  "bot_can_2hko",
  "player_threat_norm",
  "best_bench_matchup",
] as const;

export const FEATURE_DIM: number = FEATURE_NAMES.length;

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

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(min, Math.min(max, val));
}

function getStabMultiplier(attackerTypes: string[], defender: PokemonState): number {
  let best = 0;
  for (const atkType of attackerTypes) {
    let mult = 1;
    const chart = GEN3_TYPE_CHART[atkType];
    if (chart) {
      for (const defType of defender.types) {
        if (chart[defType] !== undefined) {
          mult *= chart[defType];
        }
      }
    }
    if (atkType === "Ground" && defender.ability === "Levitate") {
      mult = 0;
    }
    if (mult > best) best = mult;
  }
  return best;
}

function getEffectiveSpeedWithWeather(mon: PokemonState, weather: WeatherType): number {
  let spd = getEffectiveSpeed(mon);
  if (weather === "Rain" && mon.ability === "Swift Swim") spd *= 2;
  else if (weather === "Sun" && mon.ability === "Chlorophyll") spd *= 2;
  return spd;
}

function estimateBestAttackPercent(
  attacker: PokemonState,
  defender: PokemonState,
  weather: WeatherType,
  isReflect: boolean,
  isLightScreen: boolean
): number {
  const moves = attacker.moves;
  if (!moves || moves.length === 0) {
    // Public STAB estimate when opponent moves are hidden (BLIND mode)
    const mult = getStabMultiplier(attacker.types, defender);
    return clamp(mult * 30, 0, 100);
  }

  let bestAvg = 0;
  for (const m of moves) {
    if (m.pp <= 0 || m.disabled) continue;
    if (m.name === "Explosion" || m.name === "Self-Destruct") continue;
    try {
      const res = calcGen3Damage(attacker, defender, m.name, {
        weather,
        isReflect,
        isLightScreen,
      });
      const avg = (res.minPercent + res.maxPercent) / 2;
      if (avg > bestAvg) bestAvg = avg;
    } catch {
      // Ignore unknown move safely
    }
  }
  return clamp(bestAvg, 0, 100);
}

function getAverageAliveHp(party: PokemonState[]): { avgHp: number; aliveRatio: number } {
  if (party.length === 0) return { avgHp: 0, aliveRatio: 0 };
  const alive = party.filter((m) => !m.fainted && m.hpPercent > 0);
  const aliveRatio = clamp(alive.length / party.length, 0, 1);
  if (alive.length === 0) return { avgHp: 0, aliveRatio: 0 };
  const sumHp = alive.reduce((acc, m) => acc + clamp(m.hpPercent / 100, 0, 1), 0);
  return { avgHp: clamp(sumHp / alive.length, 0, 1), aliveRatio };
}

function statusFlags(mon: PokemonState | null): number[] {
  const st = mon?.status ?? "none";
  return [
    st === "par" ? 1 : 0,
    st === "brn" ? 1 : 0,
    st === "tox" ? 1 : 0,
    st === "psn" ? 1 : 0,
    st === "slp" ? 1 : 0,
    st === "frz" ? 1 : 0,
  ];
}

function stageVec(mon: PokemonState | null): number[] {
  if (!mon) return [0, 0, 0, 0, 0];
  return [
    clamp(mon.boosts.atk / 6, -1, 1),
    clamp(mon.boosts.def / 6, -1, 1),
    clamp(mon.boosts.spa / 6, -1, 1),
    clamp(mon.boosts.spd / 6, -1, 1),
    clamp(mon.boosts.spe / 6, -1, 1),
  ];
}

export function extractBattleFeatures(obs: BattleObservation): number[] {
  const botActive = obs.botSide.active;
  const playerActive = obs.playerSide.active;

  const botActiveHp = botActive && !botActive.fainted ? clamp(botActive.hpPercent / 100, 0, 1) : 0;
  const playerActiveHp =
    playerActive && !playerActive.fainted ? clamp(playerActive.hpPercent / 100, 0, 1) : 0;

  const botPartyStats = getAverageAliveHp(obs.botSide.party);
  const playerPartyStats = getAverageAliveHp(obs.playerSide.party);

  let speedAdv = 0;
  let botBestDmg = 0;
  let botCan2HKO = 0;
  let playerThreat = 0;
  let bestBenchMatchup = 0;

  if (botActive && playerActive && !botActive.fainted && !playerActive.fainted) {
    const botSpd = getEffectiveSpeedWithWeather(botActive, obs.weather);
    const plSpd = getEffectiveSpeedWithWeather(playerActive, obs.weather);
    if (botSpd > plSpd) speedAdv = 1;
    else if (plSpd > botSpd) speedAdv = -1;

    botBestDmg = estimateBestAttackPercent(
      botActive,
      playerActive,
      obs.weather,
      obs.playerSide.reflectTurns > 0,
      obs.playerSide.lightScreenTurns > 0
    );
    botCan2HKO = botBestDmg >= playerActive.hpPercent / 2 ? 1 : 0;

    playerThreat = estimateBestAttackPercent(
      playerActive,
      botActive,
      obs.weather,
      obs.botSide.reflectTurns > 0,
      obs.botSide.lightScreenTurns > 0
    );

    const bench = obs.botSide.party.filter((m) => !m.isActive && !m.fainted && m.hpPercent > 0);
    if (bench.length > 0) {
      let bestBenchScore = -1;
      for (const bMon of bench) {
        const offMult = getStabMultiplier(bMon.types, playerActive);
        const defMult = getStabMultiplier(playerActive.types, bMon);
        const score = clamp((offMult - defMult) / 2, -1, 1);
        if (score > bestBenchScore) bestBenchScore = score;
      }
      bestBenchMatchup = bestBenchScore;
    }
  }

  const botScreens =
    ((obs.botSide.reflectTurns > 0 ? 1 : 0) + (obs.botSide.lightScreenTurns > 0 ? 1 : 0)) / 2;
  const playerScreens =
    ((obs.playerSide.reflectTurns > 0 ? 1 : 0) + (obs.playerSide.lightScreenTurns > 0 ? 1 : 0)) / 2;

  const features = [
    botActiveHp,
    playerActiveHp,
    botPartyStats.avgHp,
    playerPartyStats.avgHp,
    botPartyStats.aliveRatio,
    playerPartyStats.aliveRatio,
    ...stageVec(botActive),
    ...stageVec(playerActive),
    ...statusFlags(botActive),
    ...statusFlags(playerActive),
    clamp(obs.botSide.spikesLayers / 3, 0, 1),
    clamp(obs.playerSide.spikesLayers / 3, 0, 1),
    clamp(botScreens, 0, 1),
    clamp(playerScreens, 0, 1),
    obs.weather === "Sun" ? 1 : 0,
    obs.weather === "Rain" ? 1 : 0,
    obs.weather === "Sand" ? 1 : 0,
    speedAdv,
    clamp(botBestDmg / 100, 0, 1),
    botCan2HKO,
    clamp(playerThreat / 100, 0, 1),
    clamp(bestBenchMatchup, -1, 1),
  ];

  return features.map((v) => clamp(v, -1, 1));
}
