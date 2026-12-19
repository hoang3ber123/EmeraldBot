import { describe, expect, it } from "vitest";
import {
  extractBattleFeatures,
  FEATURE_DIM,
  FEATURE_NAMES,
} from "../src/stateFeatures.js";
import type { BattleObservation, PokemonState } from "../src/types.js";

function makeMon(overrides: Partial<PokemonState> = {}): PokemonState {
  return {
    species: "Swampert",
    level: 50,
    hp: 100,
    maxHp: 100,
    hpPercent: 100,
    status: "none",
    types: ["Water", "Ground"],
    ability: "Torrent",
    item: "Leftovers",
    moves: [
      { name: "Surf", pp: 15, maxPp: 15, disabled: false },
      { name: "Earthquake", pp: 10, maxPp: 10, disabled: false },
    ],
    boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    fainted: false,
    isActive: true,
    ...overrides,
  };
}

function makeBaseObs(): BattleObservation {
  const manectric = makeMon({
    species: "Manectric",
    types: ["Electric"],
    ability: "Static",
    moves: [{ name: "Thunderbolt", pp: 15, maxPp: 15, disabled: false }],
  });
  const swampert = makeMon({
    species: "Swampert",
    types: ["Water", "Ground"],
    isActive: false,
  });
  const gyarados = makeMon({
    species: "Gyarados",
    types: ["Water", "Flying"],
    ability: "Intimidate",
    moves: [{ name: "Waterfall", pp: 15, maxPp: 15, disabled: false }],
  });

  return {
    turn: 1,
    mode: "OPEN",
    weather: "None",
    forceSwitch: false,
    botSide: {
      active: manectric,
      party: [manectric, swampert],
      spikesLayers: 0,
      reflectTurns: 0,
      lightScreenTurns: 0,
    },
    playerSide: {
      active: gyarados,
      party: [gyarados],
      spikesLayers: 0,
      reflectTurns: 0,
      lightScreenTurns: 0,
    },
    recentEvents: [],
  };
}

describe("Hybrid H1: State Feature Extractor", () => {
  it("returns fixed FEATURE_DIM vector with zero NaN/Infinity in both OPEN and BLIND modes", () => {
    expect(FEATURE_NAMES.length).toBe(FEATURE_DIM);
    expect(FEATURE_DIM).toBeGreaterThanOrEqual(35);

    const openObs = makeBaseObs();
    const openVec = extractBattleFeatures(openObs);
    expect(openVec.length).toBe(FEATURE_DIM);
    for (const v of openVec) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
    }

    const blindObs: BattleObservation = {
      ...openObs,
      mode: "BLIND",
      playerSide: {
        ...openObs.playerSide,
        active: {
          ...openObs.playerSide.active!,
          ability: null,
          item: null,
          moves: null,
        },
      },
    };
    const blindVec = extractBattleFeatures(blindObs);
    expect(blindVec.length).toBe(FEATURE_DIM);
    for (const v of blindVec) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it("accurately reflects HP drop, Gen 3 Paralysis (-75% Speed), and Spikes layers", () => {
    const base = makeBaseObs();
    const baseVec = extractBattleFeatures(base);

    const idxBotHp = FEATURE_NAMES.indexOf("bot_active_hp");
    const idxBotPar = FEATURE_NAMES.indexOf("bot_status_par");
    const idxSpeedAdv = FEATURE_NAMES.indexOf("speed_advantage");
    const idxBotSpikes = FEATURE_NAMES.indexOf("bot_spikes");

    // Manectric (105 Spe) outspeeds Gyarados (81 Spe) initially
    expect(baseVec[idxBotHp]).toBe(1);
    expect(baseVec[idxBotPar]).toBe(0);
    expect(baseVec[idxSpeedAdv]).toBe(1);
    expect(baseVec[idxBotSpikes]).toBe(0);

    const modified: BattleObservation = {
      ...base,
      botSide: {
        ...base.botSide,
        spikesLayers: 3,
        active: {
          ...base.botSide.active!,
          hpPercent: 40,
          status: "par",
        },
      },
    };
    const modVec = extractBattleFeatures(modified);
    expect(modVec[idxBotHp]).toBeCloseTo(0.4, 5);
    expect(modVec[idxBotPar]).toBe(1);
    // Gen 3 Paralysis cuts Manectric Speed by 75% -> slower than Gyarados
    expect(modVec[idxSpeedAdv]).toBe(-1);
    expect(modVec[idxBotSpikes]).toBe(1);
  });
});
