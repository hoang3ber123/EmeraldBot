import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { MasterBattleAgent } from "../src/expectimaxAgent.js";
import { FEATURE_DIM } from "../src/stateFeatures.js";
import type { BattleObservation, PokemonState } from "../src/types.js";
import {
  evaluateWithValueNet,
  isValueNetReady,
  predictWinProb,
} from "../src/valueNetwork.js";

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
      { name: "Earthquake", pp: 10, maxPp: 10, disabled: false },
      { name: "Surf", pp: 15, maxPp: 15, disabled: false },
      { name: "Ice Beam", pp: 10, maxPp: 10, disabled: false },
      { name: "Protect", pp: 10, maxPp: 10, disabled: false },
    ],
    boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    fainted: false,
    isActive: false,
    ...overrides,
  };
}

describe("Hybrid H3: Pure TS Value Network & Hybrid Agent", () => {
  it("loads value_net_weights.json and outputs valid P(win) in (0, 1) with sanity check", () => {
    expect(isValueNetReady()).toBe(true);

    const dominantObs: BattleObservation = {
      turn: 5,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: makeMon({ species: "Swampert", hpPercent: 100, isActive: true }),
        party: [
          makeMon({ species: "Swampert", hpPercent: 100, isActive: true }),
          makeMon({ species: "Metagross", types: ["Steel", "Psychic"], hpPercent: 100 }),
        ],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
      },
      playerSide: {
        active: makeMon({ species: "Blaziken", types: ["Fire", "Fighting"], hpPercent: 10, isActive: true }),
        party: [
          makeMon({ species: "Blaziken", types: ["Fire", "Fighting"], hpPercent: 10, isActive: true }),
          makeMon({ species: "Sceptile", types: ["Grass"], hpPercent: 0, fainted: true }),
        ],
        spikesLayers: 2,
        reflectTurns: 0,
        lightScreenTurns: 0,
      },
      recentEvents: [],
    };

    const losingObs: BattleObservation = {
      turn: 5,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: makeMon({ species: "Blaziken", types: ["Fire", "Fighting"], hpPercent: 10, isActive: true }),
        party: [
          makeMon({ species: "Blaziken", types: ["Fire", "Fighting"], hpPercent: 10, isActive: true }),
          makeMon({ species: "Sceptile", types: ["Grass"], hpPercent: 0, fainted: true }),
        ],
        spikesLayers: 2,
        reflectTurns: 0,
        lightScreenTurns: 0,
      },
      playerSide: {
        active: makeMon({ species: "Swampert", hpPercent: 100, isActive: true }),
        party: [
          makeMon({ species: "Swampert", hpPercent: 100, isActive: true }),
          makeMon({ species: "Metagross", types: ["Steel", "Psychic"], hpPercent: 100 }),
        ],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
      },
      recentEvents: [],
    };

    const pWinDom = evaluateWithValueNet(dominantObs);
    const pWinLose = evaluateWithValueNet(losingObs);

    expect(pWinDom).not.toBeNull();
    expect(pWinLose).not.toBeNull();
    expect(Number.isFinite(pWinDom!)).toBe(true);
    expect(Number.isFinite(pWinLose!)).toBe(true);
    expect(pWinDom!).toBeGreaterThan(0);
    expect(pWinDom!).toBeLessThan(1);
    expect(pWinLose!).toBeGreaterThan(0);
    expect(pWinLose!).toBeLessThan(1);
    expect(pWinDom!).toBeGreaterThan(pWinLose! + 0.35);

    console.log(
      `[H3 Sanity] Dominant P(win)=${pWinDom!.toFixed(4)} vs Losing P(win)=${pWinLose!.toFixed(4)}`
    );
  });

  it("benchmarks 1,000 predictWinProb calls and 20 6v6 Hybrid Expectimax turns (< 10ms avg, < 70ms max)", () => {
    const features = new Array<number>(FEATURE_DIM).fill(0.25);

    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) {
      const p = predictWinProb(features);
      if (p === null) throw new Error("predictWinProb returned null");
    }
    const inferTotalMs = performance.now() - t0;
    const inferPerCallMs = inferTotalMs / 1000;

    console.log(
      `[H3 Inference Benchmark] 1000 calls in ${inferTotalMs.toFixed(2)}ms (${inferPerCallMs.toFixed(5)} ms/call)`
    );
    expect(inferPerCallMs).toBeLessThan(0.1);

    const prevEnv = process.env.USE_VALUE_NET;
    const prevDeep = process.env.USE_DEEP_SEARCH;
    process.env.USE_VALUE_NET = "true";
    process.env.USE_DEEP_SEARCH = "false";
    try {
      const agent = new MasterBattleAgent();
      const botParty = [
        makeMon({ species: "Swampert", isActive: true }),
        makeMon({ species: "Metagross", types: ["Steel", "Psychic"] }),
        makeMon({ species: "Salamence", types: ["Dragon", "Flying"], ability: "Intimidate" }),
        makeMon({ species: "Blissey", types: ["Normal"] }),
        makeMon({ species: "Skarmory", types: ["Steel", "Flying"] }),
        makeMon({ species: "Gengar", types: ["Ghost", "Poison"], ability: "Levitate" }),
      ];
      const playerParty = [
        makeMon({ species: "Tyranitar", types: ["Rock", "Dark"], isActive: true }),
        makeMon({ species: "Milotic", types: ["Water"] }),
        makeMon({ species: "Flygon", types: ["Ground", "Dragon"], ability: "Levitate" }),
        makeMon({ species: "Breloom", types: ["Grass", "Fighting"] }),
        makeMon({ species: "Magneton", types: ["Electric", "Steel"] }),
        makeMon({ species: "Snorlax", types: ["Normal"] }),
      ];

      const timings: number[] = [];
      for (let turn = 1; turn <= 20; turn++) {
        const obs: BattleObservation = {
          turn,
          mode: "OPEN",
          weather: "Sand",
          forceSwitch: false,
          botSide: {
            active: botParty[0],
            party: botParty,
            spikesLayers: 1,
            reflectTurns: 0,
            lightScreenTurns: 0,
          },
          playerSide: {
            active: playerParty[0],
            party: playerParty,
            spikesLayers: 1,
            reflectTurns: 0,
            lightScreenTurns: 0,
          },
          recentEvents: [],
        };
        const start = performance.now();
        agent.decideAction(obs, { deterministic: true });
        timings.push(performance.now() - start);
      }

      const avgMs = timings.reduce((a, b) => a + b, 0) / timings.length;
      const maxMs = Math.max(...timings);
      console.log(
        `[H3 Hybrid 6v6 Benchmark 20 turns] avg=${avgMs.toFixed(2)}ms, max=${maxMs.toFixed(2)}ms`
      );
      expect(avgMs).toBeLessThan(10);
      expect(maxMs).toBeLessThan(70);
    } finally {
      if (prevEnv === undefined) delete process.env.USE_VALUE_NET;
      else process.env.USE_VALUE_NET = prevEnv;
      if (prevDeep === undefined) delete process.env.USE_DEEP_SEARCH;
      else process.env.USE_DEEP_SEARCH = prevDeep;
    }
  });
});
