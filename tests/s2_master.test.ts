import { describe, expect, it } from "vitest";
import {
  USE_DEEP_SEARCH,
  USE_OPPONENT_MODEL,
  USE_SMART_LEAD,
  USE_VALUE_NET,
} from "../src/config.js";
import { MasterBattleAgent } from "../src/expectimaxAgent.js";
import { selectOptimalLead } from "../src/leadSelector.js";
import { OpponentBehaviorModel } from "../src/opponentModel.js";
import type { BattleObservation, PokemonState } from "../src/types.js";

function makeMon(overrides: Partial<PokemonState>): PokemonState {
  return {
    species: "Swampert",
    level: 50,
    hp: 100,
    maxHp: 100,
    hpPercent: 100,
    status: "none",
    types: ["Water", "Ground"],
    ability: "Torrent",
    item: null,
    moves: [
      { name: "Surf", pp: 24, maxPp: 24, disabled: false },
      { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
      { name: "Ice Beam", pp: 16, maxPp: 16, disabled: false },
      { name: "Protect", pp: 16, maxPp: 16, disabled: false },
    ],
    boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
    fainted: false,
    isActive: false,
    ...overrides,
  };
}

describe("S2 Master: Team-Aware Lead Selector & Adaptive Opponent Model", () => {
  it("preserves the Ace in the back when a suitable pivot/support lead exists in disadvantaged matchups", () => {
    process.env.USE_SMART_LEAD = "true";

    const skarmory = makeMon({
      species: "Skarmory",
      level: 75,
      types: ["Steel", "Flying"],
      ability: "Keen Eye",
      moves: [
        { name: "Spikes", pp: 32, maxPp: 32, disabled: false },
        { name: "Aerial Ace", pp: 32, maxPp: 32, disabled: false },
        { name: "Steel Wing", pp: 32, maxPp: 32, disabled: false },
        { name: "Toxic", pp: 16, maxPp: 16, disabled: false },
      ],
    });
    const metagrossAce = makeMon({
      species: "Metagross",
      level: 78,
      types: ["Steel", "Psychic"],
      ability: "Clear Body",
      item: "Sitrus Berry",
      moves: [
        { name: "Meteor Mash", pp: 16, maxPp: 16, disabled: false },
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Shadow Ball", pp: 24, maxPp: 24, disabled: false },
        { name: "Agility", pp: 32, maxPp: 32, disabled: false },
      ],
    });
    const claydolFoe = makeMon({
      species: "Claydol",
      level: 75,
      types: ["Ground", "Psychic"],
      ability: "Levitate",
      isActive: true,
      moves: [
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Ancient Power", pp: 8, maxPp: 8, disabled: false },
        { name: "Reflect", pp: 32, maxPp: 32, disabled: false },
        { name: "Light Screen", pp: 32, maxPp: 32, disabled: false },
      ],
    });

    const leadIdx = selectOptimalLead(
      [metagrossAce, skarmory],
      claydolFoe,
      "OPEN",
      "None",
      [claydolFoe, makeMon({ species: "Swampert", level: 75 }), makeMon({ species: "Tyranitar", level: 75 })]
    );
    expect(leadIdx).toBe(1); // Skarmory leads, Metagross Ace preserved in back
  });

  it("smooths opponent tendencies with Beta prior, adapts after repeated switches, resets cleanly, and obeys Zero Input Reading", () => {
    const model = new OpponentBehaviorModel();
    const prior = model.getStats();
    expect(prior.switchRateOnBadMatchup).toBeLessThan(0.3);

    const botMon = makeMon({
      species: "Swampert",
      isActive: true,
      moves: [{ name: "Earthquake", pp: 16, maxPp: 16, disabled: false }],
    });
    const foeA = makeMon({ species: "Magneton", types: ["Electric", "Steel"], isActive: true });
    const foeB = makeMon({ species: "Zapdos", types: ["Electric", "Flying"], isActive: false });

    const makeObs = (turn: number, activeFoe: PokemonState, benchFoe: PokemonState, events: string[]): BattleObservation => ({
      turn,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: botMon,
        party: [botMon],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: activeFoe,
        party: [activeFoe, benchFoe],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: events,
    });

    // Turn 1: initial observation (no prior transition yet -> stays at prior)
    model.observePublicTurn(makeObs(1, foeA, foeB, []), true);
    expect(model.getStats().switchRateOnBadMatchup).toBeCloseTo(prior.switchRateOnBadMatchup, 5);

    // Repeated voluntary switches on bad matchups (turns 2..5)
    model.observePublicTurn(makeObs(2, { ...foeB, isActive: true }, { ...foeA, isActive: false }, []), true);
    model.observePublicTurn(makeObs(3, { ...foeA, isActive: true }, { ...foeB, isActive: false }, []), true);
    model.observePublicTurn(makeObs(4, { ...foeB, isActive: true }, { ...foeA, isActive: false }, []), true);
    model.observePublicTurn(makeObs(5, { ...foeA, isActive: true }, { ...foeB, isActive: false }, []), true);

    const adapted = model.getStats();
    expect(adapted.switchRateOnBadMatchup).toBeGreaterThan(0.5);

    // Auto-reset when a new match starts at turn 1
    model.observePublicTurn(makeObs(1, foeA, foeB, []), false);
    expect(model.getStats().observedTurns).toBe(0);
    expect(model.getStats().switchRateOnBadMatchup).toBeCloseTo(prior.switchRateOnBadMatchup, 5);
  });

  it("keeps integrated S2 latency strictly below 70ms max", () => {
    process.env.USE_VALUE_NET = "false";
    process.env.USE_DEEP_SEARCH = "true";
    process.env.USE_SMART_LEAD = "true";
    process.env.USE_OPPONENT_MODEL = "true";

    const agent = new MasterBattleAgent();
    const botA = makeMon({ species: "Swampert", isActive: true });
    const botB = makeMon({ species: "Salamence", types: ["Dragon", "Flying"] });
    const botC = makeMon({ species: "Metagross", types: ["Steel", "Psychic"] });
    const plA = makeMon({ species: "Tyranitar", types: ["Rock", "Dark"], isActive: true });
    const plB = makeMon({ species: "Zapdos", types: ["Electric", "Flying"] });

    const obs: BattleObservation = {
      turn: 1,
      mode: "OPEN",
      weather: "Sand",
      forceSwitch: false,
      botSide: {
        active: botA,
        party: [botA, botB, botC],
        spikesLayers: 1,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: plA,
        party: [plA, plB],
        spikesLayers: 1,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: [],
    };

    const timings: number[] = [];
    for (let t = 1; t <= 15; t++) {
      obs.turn = t;
      const t0 = performance.now();
      const act = agent.decideAction(obs, { deterministic: true });
      timings.push(performance.now() - t0);
      expect(act.type === "MOVE" || act.type === "SWITCH").toBe(true);
    }

    const maxMs = Math.max(...timings);
    expect(maxMs).toBeLessThan(70);
  });

  it("exposes v2-master default flags (DEEP_SEARCH=true, SMART_LEAD=true, OPPONENT_MODEL=false, VALUE_NET=false)", () => {
    expect(USE_DEEP_SEARCH).toBe(true);
    expect(USE_SMART_LEAD).toBe(true);
    expect(USE_OPPONENT_MODEL).toBe(false);
    expect(USE_VALUE_NET).toBe(false);
  });

  it("does not pick Soft-Boiled at 100% HP when a valid attack exists", () => {
    process.env.USE_VALUE_NET = "false";
    process.env.USE_DEEP_SEARCH = "true";
    process.env.USE_SMART_LEAD = "true";
    process.env.USE_OPPONENT_MODEL = "false";

    const agent = new MasterBattleAgent();
    const blissey = makeMon({
      species: "Blissey",
      level: 100,
      types: ["Normal"],
      ability: "Natural Cure",
      item: "Leftovers",
      hp: 714,
      maxHp: 714,
      hpPercent: 100,
      isActive: true,
      moves: [
        { name: "Soft-Boiled", pp: 16, maxPp: 16, disabled: false },
        { name: "Ice Beam", pp: 16, maxPp: 16, disabled: false },
        { name: "Seismic Toss", pp: 32, maxPp: 32, disabled: false },
        { name: "Toxic", pp: 16, maxPp: 16, disabled: false },
      ],
    });
    const flygon = makeMon({
      species: "Flygon",
      level: 100,
      types: ["Ground", "Dragon"],
      ability: "Levitate",
      item: "Leftovers",
      hp: 301,
      maxHp: 301,
      hpPercent: 100,
      isActive: true,
      moves: [
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Rock Slide", pp: 16, maxPp: 16, disabled: false },
        { name: "Quick Attack", pp: 48, maxPp: 48, disabled: false },
        { name: "Screech", pp: 64, maxPp: 64, disabled: false },
      ],
    });

    const obs: BattleObservation = {
      turn: 143,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: blissey,
        party: [blissey],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: flygon,
        party: [flygon],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: [],
    };

    const action = agent.decideAction(obs, { deterministic: true });
    expect(action.type === "MOVE" && action.moveName === "Soft-Boiled").toBe(false);
  });

  it("avoids Spikes at 3 layers and Whirlwind against a single remaining foe", () => {
    process.env.USE_VALUE_NET = "false";
    process.env.USE_DEEP_SEARCH = "true";
    process.env.USE_SMART_LEAD = "true";
    process.env.USE_OPPONENT_MODEL = "false";

    const agent = new MasterBattleAgent();
    const skarmory = makeMon({
      species: "Skarmory",
      level: 100,
      types: ["Steel", "Flying"],
      ability: "Keen Eye",
      item: "Leftovers",
      hp: 334,
      maxHp: 334,
      hpPercent: 100,
      isActive: true,
      moves: [
        { name: "Spikes", pp: 32, maxPp: 32, disabled: false },
        { name: "Whirlwind", pp: 32, maxPp: 32, disabled: false },
        { name: "Toxic", pp: 16, maxPp: 16, disabled: false },
        { name: "Drill Peck", pp: 32, maxPp: 32, disabled: false },
      ],
    });
    const foeSkarmory = makeMon({
      species: "Skarmory",
      level: 100,
      types: ["Steel", "Flying"],
      ability: "Keen Eye",
      item: "Leftovers",
      hp: 334,
      maxHp: 334,
      hpPercent: 100,
      isActive: true,
      moves: [
        { name: "Spikes", pp: 32, maxPp: 32, disabled: false },
        { name: "Whirlwind", pp: 32, maxPp: 32, disabled: false },
        { name: "Toxic", pp: 16, maxPp: 16, disabled: false },
        { name: "Drill Peck", pp: 32, maxPp: 32, disabled: false },
      ],
    });

    const obs: BattleObservation = {
      turn: 143,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: skarmory,
        party: [skarmory],
        spikesLayers: 3,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: foeSkarmory,
        party: [foeSkarmory],
        spikesLayers: 3,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: [],
    };

    const action = agent.decideAction(obs, { deterministic: true });
    expect(action.type).toBe("MOVE");
    if (action.type === "MOVE") {
      expect(action.moveName).toBe("Drill Peck");
    }
  });
});
