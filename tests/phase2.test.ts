import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BeliefStateTracker } from "../src/beliefState.js";
import {
  calcGen3Damage,
  calcSpikesDamagePercent,
  getEffectiveSpeed,
} from "../src/gen3Evaluator.js";
import { filterObservation, type RawBattleInput } from "../src/observationFilter.js";
import type { MetaSetPrior, PokemonState } from "../src/types.js";

function makePokemon(overrides: Partial<PokemonState> = {}): PokemonState {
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
    ],
    boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
    fainted: false,
    isActive: true,
    ...overrides,
  };
}

describe("Phase 2: Gen 3 Evaluator, Observation Filter & Belief State", () => {
  it("(a) Shadow Ball is Physical and Fire Punch is Special in Gen 3", () => {
    const gengar = makePokemon({
      species: "Gengar",
      types: ["Ghost", "Poison"],
      ability: "Levitate",
    });
    const metagross = makePokemon({
      species: "Metagross",
      types: ["Steel", "Psychic"],
      ability: "Clear Body",
    });

    const shadowBall = calcGen3Damage(gengar, metagross, "Shadow Ball");
    expect(shadowBall.isPhysical).toBe(true);

    const firePunch = calcGen3Damage(gengar, metagross, "Fire Punch");
    expect(firePunch.isPhysical).toBe(false);
  });

  it("(b) Paralysis reduces Speed by 75% and Spikes 1/2/3 layers + immunities work", () => {
    const healthy = makePokemon({ species: "Swampert", level: 50, status: "none" });
    const paralyzed = makePokemon({ species: "Swampert", level: 50, status: "par" });

    const healthySpeed = getEffectiveSpeed(healthy, 60);
    const paraSpeed = getEffectiveSpeed(paralyzed, 60);
    expect(paraSpeed).toBe(Math.floor(healthySpeed * 0.25));

    const grounded = makePokemon({ types: ["Water", "Ground"], ability: "Torrent" });
    expect(calcSpikesDamagePercent(grounded, 1)).toBe(12.5);
    expect(calcSpikesDamagePercent(grounded, 2)).toBe(16.67);
    expect(calcSpikesDamagePercent(grounded, 3)).toBe(25);

    const flying = makePokemon({ types: ["Dragon", "Flying"], ability: "Intimidate" });
    expect(calcSpikesDamagePercent(flying, 3)).toBe(0);

    const levitate = makePokemon({ types: ["Ground", "Dragon"], ability: "Levitate" });
    expect(calcSpikesDamagePercent(levitate, 3)).toBe(0);
  });

  it("(c) observationFilter in BLIND mode hides unrevealed info and bench Pokemon", () => {
    const botActive = makePokemon({ species: "Swampert", isActive: true });
    const playerActive = makePokemon({
      species: "Metagross",
      types: ["Steel", "Psychic"],
      ability: "Clear Body",
      item: "Choice Band",
      isActive: true,
    });
    const playerBench = makePokemon({
      species: "Salamence",
      types: ["Dragon", "Flying"],
      ability: "Intimidate",
      item: "Leftovers",
      isActive: false,
    });

    const raw: RawBattleInput = {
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
        party: [playerActive, playerBench],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
        safeguardTurns: 0,
        mistTurns: 0,
      },
      recentEvents: [],
      playerPendingAction: { type: "MOVE", moveIndex: 0 },
    };

    const blindObs = filterObservation(raw, "BLIND");
    expect(blindObs.mode).toBe("BLIND");
    expect((blindObs as RawBattleInput).playerPendingAction).toBeUndefined();
    expect(blindObs.playerSide.active?.ability).toBeNull();
    expect(blindObs.playerSide.active?.item).toBeNull();
    expect(blindObs.playerSide.active?.moves).toBeNull();
    expect(blindObs.playerSide.party).toHaveLength(1);
    expect(blindObs.playerSide.party[0]?.species).toBe("Metagross");
  });

  it("(d) beliefState identifies Leftovers, Lum Berry and updates minSpeed", () => {
    const tracker = new BeliefStateTracker();
    tracker.initPokemon("Metagross");

    tracker.updateFromEvents(
      "Metagross",
      [
        "Metagross restored a little HP using its Leftovers!",
        "Metagross moved first!",
      ],
      85
    );

    const metaBelief = tracker.getBelief("Metagross");
    expect(metaBelief?.lockedItem).toBe("Leftovers");
    expect(metaBelief?.minSpeed).toBeGreaterThanOrEqual(86);

    tracker.initPokemon("Salamence");
    tracker.updateFromEvents("Salamence", [
      "Salamence's Lum Berry cured its paralysis!",
    ]);
    expect(tracker.getBelief("Salamence")?.lockedItem).toBe("Lum Berry");
  });

  it("(e) gen3_meta_priors.json contains no Gen 4+ moves or items", () => {
    const priorsPath = path.resolve(process.cwd(), "data/gen3_meta_priors.json");
    const raw = fs.readFileSync(priorsPath, "utf-8");
    const priors = JSON.parse(raw) as MetaSetPrior[];

    const forbiddenGen4Plus = new Set([
      "Stealth Rock",
      "Life Orb",
      "Choice Scarf",
      "Choice Specs",
      "Close Combat",
      "Draco Meteor",
      "Toxic Spikes",
    ]);

    for (const entry of priors) {
      for (const set of entry.sets) {
        expect(forbiddenGen4Plus.has(set.item)).toBe(false);
        for (const move of set.moves) {
          expect(forbiddenGen4Plus.has(move)).toBe(false);
        }
      }
    }
  });
});
