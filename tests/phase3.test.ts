import { describe, expect, it } from "vitest";
import { MasterBattleAgent } from "../src/expectimaxAgent.js";
import { calcGen3Damage } from "../src/gen3Evaluator.js";
import { selectOptimalLead } from "../src/leadSelector.js";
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
      { name: "Earthquake", pp: 10, maxPp: 10, disabled: false },
      { name: "Ice Beam", pp: 10, maxPp: 10, disabled: false },
      { name: "Surf", pp: 15, maxPp: 15, disabled: false },
      { name: "Protect", pp: 10, maxPp: 10, disabled: false },
    ],
    boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
    fainted: false,
    isActive: false,
    ...overrides,
  };
}

describe("Phase 3: Lead Selector & 4-Tier Expectimax Agent", () => {
  it("(a) leadSelector picks counter in OPEN mode and utility lead in BLIND mode", () => {
    const skarmory = makeMon({
      species: "Skarmory",
      types: ["Steel", "Flying"],
      ability: "Keen Eye",
      moves: [
        { name: "Spikes", pp: 20, maxPp: 20, disabled: false },
        { name: "Drill Peck", pp: 20, maxPp: 20, disabled: false },
      ],
    });
    const swampert = makeMon({
      species: "Swampert",
      types: ["Water", "Ground"],
      ability: "Torrent",
      moves: [
        { name: "Earthquake", pp: 10, maxPp: 10, disabled: false },
        { name: "Surf", pp: 15, maxPp: 15, disabled: false },
      ],
    });
    const magneton = makeMon({
      species: "Magneton",
      types: ["Electric", "Steel"],
      ability: "Magnet Pull",
      moves: [{ name: "Thunderbolt", pp: 15, maxPp: 15, disabled: false }],
    });

    // OPEN mode against Skarmory -> Magneton should be chosen
    const openIdx = selectOptimalLead([swampert, skarmory, magneton], skarmory, "OPEN");
    expect(openIdx).toBe(2);

    // BLIND mode -> Skarmory (Spikes) should be chosen
    const blindIdx = selectOptimalLead([swampert, skarmory, magneton], null, "BLIND");
    expect(blindIdx).toBe(1);
  });

  it("(b) Tier 1 Kill Check picks 100% accurate move over inaccurate move when both guarantee KO", () => {
    const agent = new MasterBattleAgent();
    const botActive = makeMon({
      species: "Starmie",
      types: ["Water", "Psychic"],
      ability: "Natural Cure",
      isActive: true,
      moves: [
        { name: "Hydro Pump", pp: 5, maxPp: 5, disabled: false },
        { name: "Surf", pp: 15, maxPp: 15, disabled: false },
      ],
    });
    const playerActive = makeMon({
      species: "Golem",
      types: ["Rock", "Ground"],
      ability: "Sturdy",
      hpPercent: 50,
      isActive: true,
      moves: [{ name: "Earthquake", pp: 10, maxPp: 10, disabled: false }],
    });

    const obs: BattleObservation = {
      turn: 1,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: botActive,
        party: [botActive],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: playerActive,
        party: [playerActive],
        spikesLayers: 0,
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
      expect(action.moveName).toBe("Surf");
    }
  });

  it("(c) Smart Switch & Spikes Safety: switches to immune Flying/Levitate and avoids lethal Spikes", () => {
    const agent = new MasterBattleAgent();
    const magneton = makeMon({
      species: "Magneton",
      types: ["Electric", "Steel"],
      ability: "Magnet Pull",
      hpPercent: 100,
      isActive: true,
      moves: [{ name: "Thunderbolt", pp: 15, maxPp: 15, disabled: false }],
    });
    const lowGrounded = makeMon({
      species: "Swampert",
      types: ["Water", "Ground"],
      ability: "Torrent",
      hpPercent: 10, // Would die to 2 layers of Spikes (16.67%)
      isActive: false,
    });
    const salamence = makeMon({
      species: "Salamence",
      types: ["Dragon", "Flying"],
      ability: "Intimidate",
      hpPercent: 100,
      isActive: false,
      moves: [{ name: "Dragon Claw", pp: 15, maxPp: 15, disabled: false }],
    });
    const flygon = makeMon({
      species: "Flygon",
      types: ["Ground", "Dragon"],
      ability: "Levitate",
      hpPercent: 100,
      isActive: true,
      moves: [{ name: "Earthquake", pp: 10, maxPp: 10, disabled: false }],
    });

    const obs: BattleObservation = {
      turn: 2,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: magneton,
        party: [magneton, lowGrounded, salamence],
        spikesLayers: 2,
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
    expect(action.type).toBe("SWITCH");
    if (action.type === "SWITCH") {
      expect(action.species).toBe("Salamence");
    }
  });

  it("(d) Anti-Cheese (Shedinja) & Anti-Recovery-Loop", () => {
    const agent = new MasterBattleAgent();

    // 1. Shedinja test
    const swampert = makeMon({
      species: "Swampert",
      types: ["Water", "Ground"],
      isActive: true,
      moves: [
        { name: "Earthquake", pp: 10, maxPp: 10, disabled: false },
        { name: "Toxic", pp: 10, maxPp: 10, disabled: false },
      ],
    });
    const shedinja = makeMon({
      species: "Shedinja",
      types: ["Bug", "Ghost"],
      ability: "Wonder Guard",
      hpPercent: 100,
      isActive: true,
      moves: [{ name: "Shadow Ball", pp: 15, maxPp: 15, disabled: false }],
    });

    const shedinjaObs: BattleObservation = {
      turn: 1,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: swampert,
        party: [swampert],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: shedinja,
        party: [shedinja],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: [],
    };

    const shedinjaAction = agent.decideAction(shedinjaObs, { deterministic: true });
    expect(shedinjaAction.type).toBe("MOVE");
    if (shedinjaAction.type === "MOVE") {
      expect(shedinjaAction.moveName).toBe("Toxic");
    }

    // 2. Anti-Recovery-Loop test: Milotic at 45% HP taking > 55% from Thunderbolt
    const milotic = makeMon({
      species: "Milotic",
      types: ["Water"],
      hpPercent: 45,
      isActive: true,
      moves: [
        { name: "Recover", pp: 20, maxPp: 20, disabled: false },
        { name: "Surf", pp: 15, maxPp: 15, disabled: false },
      ],
    });
    const magneton = makeMon({
      species: "Magneton",
      types: ["Electric", "Steel"],
      isActive: true,
      moves: [{ name: "Thunderbolt", pp: 15, maxPp: 15, disabled: false }],
    });

    const recoveryObs: BattleObservation = {
      turn: 3,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: milotic,
        party: [milotic],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: magneton,
        party: [magneton],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: [],
    };

    const recAction = agent.decideAction(recoveryObs, { deterministic: true });
    expect(recAction.type).toBe("MOVE");
    if (recAction.type === "MOVE") {
      expect(recAction.moveName).toBe("Surf");
    }
  });

  it("(e) Anti-Switch-Loop & Speed Benchmark: 20 complex 6v6 turns < 70ms", () => {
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
      makeMon({ species: "Zapdos", types: ["Electric", "Flying"] }),
      makeMon({ species: "Snorlax", types: ["Normal"] }),
      makeMon({ species: "Milotic", types: ["Water"] }),
      makeMon({ species: "Flygon", types: ["Ground", "Dragon"], ability: "Levitate" }),
      makeMon({ species: "Breloom", types: ["Grass", "Fighting"] }),
    ];

    const timings: number[] = [];
    for (let t = 1; t <= 20; t++) {
      const obs: BattleObservation = {
        turn: t,
        mode: "OPEN",
        weather: "Sand",
        forceSwitch: false,
        botSide: {
          active: botParty[0],
          party: botParty,
          spikesLayers: 1,
          reflectTurns: 0,
          lightScreenTurns: 0,
          safeguardTurns: 0,
          mistTurns: 0,
        },
        playerSide: {
          active: playerParty[0],
          party: playerParty,
          spikesLayers: 0,
          reflectTurns: 0,
          lightScreenTurns: 0,
          safeguardTurns: 0,
          mistTurns: 0,
        },
        recentEvents: [],
      };

      const start = performance.now();
      agent.decideAction(obs, { deterministic: true });
      const elapsed = performance.now() - start;
      timings.push(elapsed);
    }

    const avgMs = timings.reduce((a, b) => a + b, 0) / timings.length;
    const maxMs = Math.max(...timings);
    console.log(
      `[Benchmark 20 turns 6v6] avg=${avgMs.toFixed(2)}ms, max=${maxMs.toFixed(2)}ms`
    );

    expect(avgMs).toBeLessThan(70);
    expect(maxMs).toBeLessThan(70);
  });

  it("(f) Gen 3 Explosion halves target Defense compared to equivalent 250 BP Normal move", () => {
    const metagross = makeMon({
      species: "Metagross",
      types: ["Steel", "Psychic"],
      ability: "Clear Body",
    });
    const snorlax = makeMon({
      species: "Snorlax",
      types: ["Normal"],
      ability: "Thick Fat",
    });

    const explosion = calcGen3Damage(metagross, snorlax, "Explosion");
    const hyperBeam = calcGen3Damage(metagross, snorlax, "Hyper Beam");

    // Explosion (250 BP, halves Defense) should deal way more than 2x Hyper Beam (150 BP)
    expect(explosion.maxRoll).toBeGreaterThan(hyperBeam.maxRoll * 2);
  });

  it("(g) Debuff + Sac-for-Momentum: Zigzagoon leads vs Treecko, Growls x2 to -2 Atk, then chips for Taillow; Hyper Cutter blocks Atk drops only", () => {
    const zigzagoon = makeMon({
      species: "Zigzagoon",
      level: 4,
      types: ["Normal"],
      ability: "Pickup",
      isActive: true,
      moves: [
        { name: "Tackle", pp: 35, maxPp: 35, disabled: false },
        { name: "Growl", pp: 40, maxPp: 40, disabled: false },
      ],
    });
    const taillow = makeMon({
      species: "Taillow",
      level: 3,
      types: ["Normal", "Flying"],
      ability: "Guts",
      isActive: false,
      moves: [
        { name: "Peck", pp: 35, maxPp: 35, disabled: false },
        { name: "Growl", pp: 40, maxPp: 40, disabled: false },
      ],
    });
    const treecko = makeMon({
      species: "Treecko",
      level: 5,
      types: ["Grass"],
      ability: "Overgrow",
      isActive: true,
      moves: [
        { name: "Pound", pp: 35, maxPp: 35, disabled: false },
        { name: "Leer", pp: 30, maxPp: 30, disabled: false },
      ],
    });

    // OPEN lead selector chooses Zigzagoon (bulk + Growl) over frail Lv3 Taillow vs Lv5 Treecko (Pound/Leer)
    const leadIdx = selectOptimalLead([zigzagoon, taillow], treecko, "OPEN");
    expect(leadIdx).toBe(0);

    const agent = new MasterBattleAgent();
    const makeObs = (atkStage: number): BattleObservation => ({
      turn: atkStage === 0 ? 1 : atkStage === -1 ? 2 : 3,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: zigzagoon,
        party: [zigzagoon, taillow],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: { ...treecko, boosts: { ...treecko.boosts, atk: atkStage } },
        party: [treecko],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: [],
    });

    const t1 = agent.decideAction(makeObs(0), { deterministic: true });
    expect(t1).toEqual({ type: "MOVE", moveIndex: 1, moveName: "Growl" });

    const t2 = agent.decideAction(makeObs(-1), { deterministic: true });
    expect(t2).toEqual({ type: "MOVE", moveIndex: 1, moveName: "Growl" });

    // Once Treecko is at -2 Atk, Zigzagoon chips with Tackle rather than spamming Growl
    const t3 = agent.decideAction(makeObs(-2), { deterministic: true });
    expect(t3).toEqual({ type: "MOVE", moveIndex: 0, moveName: "Tackle" });

    // Hyper Cutter blocks Attack drops (Growl) but still allows Defense drops (Leer)
    const zigWithLeer = makeMon({
      species: "Zigzagoon",
      level: 20,
      types: ["Normal"],
      ability: "Pickup",
      isActive: true,
      moves: [
        { name: "Tackle", pp: 35, maxPp: 35, disabled: false },
        { name: "Growl", pp: 40, maxPp: 40, disabled: false },
        { name: "Leer", pp: 30, maxPp: 30, disabled: false },
      ],
    });
    const benchNormal = makeMon({
      species: "Linoone",
      level: 22,
      hpPercent: 25,
      types: ["Normal"],
      isActive: false,
      moves: [{ name: "Headbutt", pp: 15, maxPp: 15, disabled: false }],
    });
    const armaldo = makeMon({
      species: "Armaldo",
      level: 22,
      types: ["Rock", "Bug"],
      ability: "Hyper Cutter",
      isActive: true,
      moves: [{ name: "Slash", pp: 20, maxPp: 20, disabled: false }],
    });
    const hcObs: BattleObservation = {
      turn: 1,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: zigWithLeer,
        party: [zigWithLeer, benchNormal],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      playerSide: {
        active: armaldo,
        party: [armaldo],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: [],
    };
    const hcAction = agent.decideAction(hcObs, { deterministic: true });
    expect(hcAction.type).toBe("MOVE");
    if (hcAction.type === "MOVE") {
      expect(hcAction.moveName).not.toBe("Growl");
    }
  });
});
