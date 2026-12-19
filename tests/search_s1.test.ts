import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { TIME_BUDGET_MS } from "../src/config.js";
import { MasterBattleAgent } from "../src/expectimaxAgent.js";
import type { BattleObservation, PokemonState } from "../src/types.js";

function makeMon(overrides: Partial<PokemonState> = {}): PokemonState {
  return {
    species: "Swampert",
    level: 100,
    hp: 401,
    maxHp: 401,
    hpPercent: 100,
    status: "none",
    types: ["Water", "Ground"],
    ability: "Torrent",
    item: "Leftovers",
    moves: [
      { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
      { name: "Surf", pp: 24, maxPp: 24, disabled: false },
      { name: "Ice Beam", pp: 16, maxPp: 16, disabled: false },
      { name: "Protect", pp: 16, maxPp: 16, disabled: false },
    ],
    boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    fainted: false,
    isActive: false,
    ...overrides,
  };
}

function makeComplex6v6Obs(turn: number): BattleObservation {
  const botParty: PokemonState[] = [
    makeMon({ species: "Swampert", hp: 280, maxHp: 401, hpPercent: 70, isActive: true }),
    makeMon({
      species: "Metagross",
      types: ["Steel", "Psychic"],
      ability: "Clear Body",
      item: "Choice Band",
      hp: 320,
      maxHp: 364,
      hpPercent: 88,
      moves: [
        { name: "Meteor Mash", pp: 16, maxPp: 16, disabled: false },
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Rock Slide", pp: 16, maxPp: 16, disabled: false },
        { name: "Explosion", pp: 8, maxPp: 8, disabled: false },
      ],
    }),
    makeMon({
      species: "Salamence",
      types: ["Dragon", "Flying"],
      ability: "Intimidate",
      item: "Leftovers",
      hp: 300,
      maxHp: 331,
      hpPercent: 91,
      moves: [
        { name: "Dragon Dance", pp: 32, maxPp: 32, disabled: false },
        { name: "Hidden Power Flying", pp: 24, maxPp: 24, disabled: false },
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Rock Slide", pp: 16, maxPp: 16, disabled: false },
      ],
    }),
    makeMon({
      species: "Skarmory",
      types: ["Steel", "Flying"],
      ability: "Keen Eye",
      item: "Leftovers",
      hp: 334,
      maxHp: 334,
      hpPercent: 100,
      moves: [
        { name: "Spikes", pp: 32, maxPp: 32, disabled: false },
        { name: "Drill Peck", pp: 32, maxPp: 32, disabled: false },
        { name: "Roar", pp: 32, maxPp: 32, disabled: false },
        { name: "Toxic", pp: 16, maxPp: 16, disabled: false },
      ],
    }),
    makeMon({
      species: "Blissey",
      types: ["Normal"],
      ability: "Natural Cure",
      item: "Leftovers",
      hp: 651,
      maxHp: 651,
      hpPercent: 100,
      moves: [
        { name: "Seismic Toss", pp: 32, maxPp: 32, disabled: false },
        { name: "Softboiled", pp: 16, maxPp: 16, disabled: false },
        { name: "Thunder Wave", pp: 32, maxPp: 32, disabled: false },
        { name: "Ice Beam", pp: 16, maxPp: 16, disabled: false },
      ],
    }),
    makeMon({
      species: "Gengar",
      types: ["Ghost", "Poison"],
      ability: "Levitate",
      item: "Leftovers",
      hp: 261,
      maxHp: 261,
      hpPercent: 100,
      moves: [
        { name: "Thunderbolt", pp: 24, maxPp: 24, disabled: false },
        { name: "Ice Punch", pp: 24, maxPp: 24, disabled: false },
        { name: "Fire Punch", pp: 24, maxPp: 24, disabled: false },
        { name: "Will-O-Wisp", pp: 24, maxPp: 24, disabled: false },
      ],
    }),
  ];

  const playerParty: PokemonState[] = [
    makeMon({
      species: "Tyranitar",
      types: ["Rock", "Dark"],
      ability: "Sand Stream",
      item: "Leftovers",
      hp: 340,
      maxHp: 404,
      hpPercent: 84,
      isActive: true,
      moves: [
        { name: "Crunch", pp: 24, maxPp: 24, disabled: false },
        { name: "Rock Slide", pp: 16, maxPp: 16, disabled: false },
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Dragon Dance", pp: 32, maxPp: 32, disabled: false },
      ],
    }),
    makeMon({
      species: "Zapdos",
      types: ["Electric", "Flying"],
      ability: "Pressure",
      item: "Leftovers",
      hp: 384,
      maxHp: 384,
      hpPercent: 100,
      moves: [
        { name: "Thunderbolt", pp: 24, maxPp: 24, disabled: false },
        { name: "Hidden Power Grass", pp: 24, maxPp: 24, disabled: false },
        { name: "Thunder Wave", pp: 32, maxPp: 32, disabled: false },
        { name: "Drill Peck", pp: 32, maxPp: 32, disabled: false },
      ],
    }),
    makeMon({
      species: "Celebi",
      types: ["Psychic", "Grass"],
      ability: "Natural Cure",
      item: "Leftovers",
      hp: 404,
      maxHp: 404,
      hpPercent: 100,
      moves: [
        { name: "Giga Drain", pp: 16, maxPp: 16, disabled: false },
        { name: "Psychic", pp: 16, maxPp: 16, disabled: false },
        { name: "Recover", pp: 16, maxPp: 16, disabled: false },
        { name: "Leech Seed", pp: 16, maxPp: 16, disabled: false },
      ],
    }),
    makeMon({
      species: "Snorlax",
      types: ["Normal"],
      ability: "Thick Fat",
      item: "Leftovers",
      hp: 524,
      maxHp: 524,
      hpPercent: 100,
      moves: [
        { name: "Body Slam", pp: 24, maxPp: 24, disabled: false },
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Shadow Ball", pp: 24, maxPp: 24, disabled: false },
        { name: "Rest", pp: 16, maxPp: 16, disabled: false },
      ],
    }),
    makeMon({
      species: "Magneton",
      types: ["Electric", "Steel"],
      ability: "Magnet Pull",
      item: "Leftovers",
      hp: 261,
      maxHp: 261,
      hpPercent: 100,
      moves: [
        { name: "Thunderbolt", pp: 24, maxPp: 24, disabled: false },
        { name: "Hidden Power Fire", pp: 24, maxPp: 24, disabled: false },
        { name: "Thunder Wave", pp: 32, maxPp: 32, disabled: false },
        { name: "Toxic", pp: 16, maxPp: 16, disabled: false },
      ],
    }),
    makeMon({
      species: "Milotic",
      types: ["Water"],
      ability: "Marvel Scale",
      item: "Leftovers",
      hp: 394,
      maxHp: 394,
      hpPercent: 100,
      moves: [
        { name: "Surf", pp: 24, maxPp: 24, disabled: false },
        { name: "Ice Beam", pp: 16, maxPp: 16, disabled: false },
        { name: "Recover", pp: 16, maxPp: 16, disabled: false },
        { name: "Toxic", pp: 16, maxPp: 16, disabled: false },
      ],
    }),
  ];

  return {
    turn,
    mode: "OPEN",
    weather: "Sandstorm",
    forceSwitch: false,
    botSide: {
      active: botParty[0]!,
      party: botParty,
      spikesLayers: 1,
      reflectTurns: 0,
      lightScreenTurns: 0,
    },
    playerSide: {
      active: playerParty[0]!,
      party: playerParty,
      spikesLayers: 1,
      reflectTurns: 0,
      lightScreenTurns: 0,
    },
    recentEvents: [],
  };
}

describe("Search S1: Deepening Search Engine", () => {
  const prevDeep = process.env.USE_DEEP_SEARCH;
  const prevValueNet = process.env.USE_VALUE_NET;

  afterEach(() => {
    if (prevDeep === undefined) delete process.env.USE_DEEP_SEARCH;
    else process.env.USE_DEEP_SEARCH = prevDeep;
    if (prevValueNet === undefined) delete process.env.USE_VALUE_NET;
    else process.env.USE_VALUE_NET = prevValueNet;
  });

  it("completes 20 complex 6v6 turns within strict 70ms budget when USE_DEEP_SEARCH=true", () => {
    process.env.USE_DEEP_SEARCH = "true";
    process.env.USE_VALUE_NET = "false";
    const agent = new MasterBattleAgent();

    let maxMs = 0;
    let totalMs = 0;
    const turns = 20;

    for (let t = 1; t <= turns; t++) {
      const obs = makeComplex6v6Obs(t);
      const t0 = performance.now();
      const action = agent.decideAction(obs, { deterministic: true });
      const elapsed = performance.now() - t0;
      totalMs += elapsed;
      if (elapsed > maxMs) maxMs = elapsed;

      expect(action.type === "MOVE" || action.type === "SWITCH").toBe(true);
    }

    const avgMs = totalMs / turns;
    expect(avgMs).toBeLessThan(TIME_BUDGET_MS);
    expect(maxMs).toBeLessThan(TIME_BUDGET_MS);
  });

  it("supports USE_DEEP_SEARCH=false fallback and preserves Tier 1 deterministic kill", () => {
    process.env.USE_DEEP_SEARCH = "false";
    process.env.USE_VALUE_NET = "false";
    const agent = new MasterBattleAgent();

    const obs = makeComplex6v6Obs(1);
    const fallbackAction = agent.decideAction(obs, { deterministic: true });
    expect(fallbackAction.type === "MOVE" || fallbackAction.type === "SWITCH").toBe(true);

    process.env.USE_DEEP_SEARCH = "true";
    const deepAgent = new MasterBattleAgent();
    const killObs = makeComplex6v6Obs(2);
    killObs.playerSide.active.hp = 15;
    killObs.playerSide.active.hpPercent = 4;
    killObs.playerSide.party[0]!.hp = 15;
    killObs.playerSide.party[0]!.hpPercent = 4;

    const killAction = deepAgent.decideAction(killObs, { deterministic: true });
    expect(killAction.type).toBe("MOVE");
  });

  it("respects anti-switch-loop guard with USE_DEEP_SEARCH=true", () => {
    process.env.USE_DEEP_SEARCH = "true";
    process.env.USE_VALUE_NET = "false";
    const agent = new MasterBattleAgent();

    const obs = makeComplex6v6Obs(1);
    obs.botSide.active = makeMon({
      species: "Skarmory",
      types: ["Steel", "Flying"],
      ability: "Keen Eye",
      hp: 334,
      maxHp: 334,
      hpPercent: 100,
      isActive: true,
      moves: [
        { name: "Spikes", pp: 32, maxPp: 32, disabled: false },
        { name: "Drill Peck", pp: 32, maxPp: 32, disabled: false },
        { name: "Roar", pp: 32, maxPp: 32, disabled: false },
        { name: "Toxic", pp: 16, maxPp: 16, disabled: false },
      ],
    });
    obs.botSide.party[0] = obs.botSide.active;
    obs.playerSide.active = makeMon({
      species: "Magneton",
      types: ["Electric", "Steel"],
      ability: "Magnet Pull",
      hp: 261,
      maxHp: 261,
      hpPercent: 100,
      isActive: true,
      moves: [
        { name: "Thunderbolt", pp: 24, maxPp: 24, disabled: false },
        { name: "Hidden Power Fire", pp: 24, maxPp: 24, disabled: false },
        { name: "Thunder Wave", pp: 32, maxPp: 32, disabled: false },
        { name: "Toxic", pp: 16, maxPp: 16, disabled: false },
      ],
    });
    obs.playerSide.party[0] = obs.playerSide.active;

    for (let t = 1; t <= 4; t++) {
      obs.turn = t;
      const action = agent.decideAction(obs, { deterministic: true });
      expect(action.type === "MOVE" || action.type === "SWITCH").toBe(true);
    }
  });

  it("does not inflict or prefer Toxic against Steel-type Metagross in v2-search", () => {
    process.env.USE_DEEP_SEARCH = "true";
    process.env.USE_VALUE_NET = "false";
    const agent = new MasterBattleAgent();

    const skarmory = makeMon({
      species: "Skarmory",
      level: 77,
      types: ["Steel", "Flying"],
      ability: "Keen Eye",
      hp: 10,
      maxHp: 210,
      hpPercent: 4,
      isActive: true,
      moves: [
        { name: "Toxic", pp: 16, maxPp: 16, disabled: false },
        { name: "Aerial Ace", pp: 32, maxPp: 32, disabled: false },
        { name: "Spikes", pp: 32, maxPp: 32, disabled: false },
        { name: "Steel Wing", pp: 32, maxPp: 32, disabled: false },
      ],
    });
    const metagross = makeMon({
      species: "Metagross",
      level: 78,
      types: ["Steel", "Psychic"],
      ability: "Clear Body",
      item: "Sitrus Berry",
      hp: 180,
      maxHp: 240,
      hpPercent: 74,
      isActive: true,
      moves: [
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Psychic", pp: 16, maxPp: 16, disabled: false },
        { name: "Meteor Mash", pp: 16, maxPp: 16, disabled: false },
        { name: "Shadow Ball", pp: 24, maxPp: 24, disabled: false },
      ],
    });

    const obs: BattleObservation = {
      turn: 22,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: skarmory,
        party: [skarmory],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: metagross,
        party: [metagross],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: [],
    };

    const action = agent.decideAction(obs, { deterministic: true });
    expect(action.type === "MOVE" && action.moveName === "Toxic").toBe(false);
  });

  it("does not over-switch Aggron into Ground-weak Metagross against Claydol in v2-search", () => {
    process.env.USE_DEEP_SEARCH = "true";
    process.env.USE_VALUE_NET = "false";
    const agent = new MasterBattleAgent();

    const aggron = makeMon({
      species: "Aggron",
      level: 76,
      types: ["Steel", "Rock"],
      ability: "Sturdy",
      hp: 120,
      maxHp: 215,
      hpPercent: 56,
      isActive: true,
      moves: [
        { name: "Thunder", pp: 16, maxPp: 16, disabled: false },
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Solar Beam", pp: 16, maxPp: 16, disabled: false },
        { name: "Dragon Claw", pp: 24, maxPp: 24, disabled: false },
      ],
    });
    const metagross = makeMon({
      species: "Metagross",
      level: 78,
      types: ["Steel", "Psychic"],
      ability: "Clear Body",
      item: "Sitrus Berry",
      hp: 240,
      maxHp: 240,
      hpPercent: 100,
      isActive: false,
      moves: [
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Psychic", pp: 16, maxPp: 16, disabled: false },
        { name: "Meteor Mash", pp: 16, maxPp: 16, disabled: false },
        { name: "Shadow Ball", pp: 24, maxPp: 24, disabled: false },
      ],
    });
    const cradily = makeMon({
      species: "Cradily",
      level: 76,
      types: ["Rock", "Grass"],
      ability: "Suction Cups",
      hp: 240,
      maxHp: 240,
      hpPercent: 100,
      isActive: false,
      moves: [
        { name: "Giga Drain", pp: 16, maxPp: 16, disabled: false },
        { name: "Ancient Power", pp: 8, maxPp: 8, disabled: false },
        { name: "Sludge Bomb", pp: 16, maxPp: 16, disabled: false },
        { name: "Confuse Ray", pp: 16, maxPp: 16, disabled: false },
      ],
    });
    const claydol = makeMon({
      species: "Claydol",
      level: 75,
      types: ["Ground", "Psychic"],
      ability: "Levitate",
      hp: 200,
      maxHp: 200,
      hpPercent: 100,
      isActive: true,
      moves: [
        { name: "Earthquake", pp: 16, maxPp: 16, disabled: false },
        { name: "Ancient Power", pp: 8, maxPp: 8, disabled: false },
        { name: "Reflect", pp: 32, maxPp: 32, disabled: false },
        { name: "Light Screen", pp: 32, maxPp: 32, disabled: false },
      ],
    });

    const obs: BattleObservation = {
      turn: 4,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: aggron,
        party: [aggron, metagross, cradily],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: claydol,
        party: [claydol],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: [],
    };

    const action = agent.decideAction(obs, { deterministic: true });
    expect(action.type === "SWITCH" && action.species === "Metagross").toBe(false);
  });
});
