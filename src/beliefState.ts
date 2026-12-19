import fs from "node:fs";
import path from "node:path";
import { Generations, toID } from "@smogon/calc";
import type { MetaSetPrior } from "./types.js";

const gen3 = Generations.get(3);

const GENERIC_GEN3_STAB_MOVES: Record<string, string> = {
  Normal: "Body Slam",
  Fire: "Flamethrower",
  Water: "Surf",
  Electric: "Thunderbolt",
  Grass: "Giga Drain",
  Ice: "Ice Beam",
  Fighting: "Brick Break",
  Poison: "Sludge Bomb",
  Ground: "Earthquake",
  Flying: "Aerial Ace",
  Psychic: "Psychic",
  Bug: "Signal Beam",
  Rock: "Rock Slide",
  Ghost: "Shadow Ball",
  Dragon: "Dragon Claw",
  Dark: "Crunch",
  Steel: "Steel Wing",
};

export interface SetHypothesis {
  name: string;
  ability: string;
  item: string | null;
  nature: string;
  moves: string[];
  weight: number;
}

export interface PokemonBelief {
  species: string;
  knownMoves: string[];
  lockedItem: string | null;
  lockedAbility: string | null;
  minSpeed: number;
  maxSpeed: number | null;
  hypotheses: SetHypothesis[];
}

export class BeliefStateTracker {
  private priors: Map<string, MetaSetPrior["sets"]> = new Map();
  private beliefs: Map<string, PokemonBelief> = new Map();

  constructor(priorsPath?: string) {
    const resolvedPath =
      priorsPath ?? path.resolve(process.cwd(), "data/gen3_meta_priors.json");
    if (fs.existsSync(resolvedPath)) {
      const raw = fs.readFileSync(resolvedPath, "utf-8");
      const parsed = JSON.parse(raw) as MetaSetPrior[];
      for (const entry of parsed) {
        this.priors.set(entry.species, entry.sets);
      }
    }
  }

  public initPokemon(species: string): PokemonBelief {
    const existing = this.beliefs.get(species);
    if (existing) {
      return existing;
    }

    const priorSets = this.priors.get(species) ?? [];
    let hypotheses: SetHypothesis[];

    if (priorSets.length > 0) {
      const totalWeight = priorSets.reduce((acc, s) => acc + s.weight, 0);
      hypotheses = priorSets.map((s) => ({
        name: s.name,
        ability: s.ability,
        item: s.item,
        nature: s.nature,
        moves: [...s.moves],
        weight: totalWeight > 0 ? s.weight / totalWeight : 1 / priorSets.length,
      }));
    } else {
      // Generic Gen 3 STAB Fallback for species not in gen3_meta_priors.json
      const dexSpecies = gen3.species.get(toID(species));
      const types = dexSpecies?.types ?? ["Normal"];
      const fallbackMoves = types.map((t) => GENERIC_GEN3_STAB_MOVES[t] ?? "Return");
      hypotheses = [
        {
          name: "Generic Gen 3 STAB",
          ability: dexSpecies?.abilities?.[0] ?? "Pressure",
          item: null,
          nature: "Hardy",
          moves: fallbackMoves,
          weight: 1.0,
        },
      ];
    }

    const belief: PokemonBelief = {
      species,
      knownMoves: [],
      lockedItem: null,
      lockedAbility: null,
      minSpeed: 0,
      maxSpeed: null,
      hypotheses,
    };

    this.beliefs.set(species, belief);
    return belief;
  }

  public getBelief(species: string): PokemonBelief | undefined {
    return this.beliefs.get(species);
  }

  public observeMove(species: string, moveName: string): PokemonBelief {
    const belief = this.initPokemon(species);
    if (!belief.knownMoves.includes(moveName)) {
      belief.knownMoves.push(moveName);
    }

    const matching = belief.hypotheses.filter((h) => h.moves.includes(moveName));
    if (matching.length > 0) {
      const total = matching.reduce((acc, h) => acc + h.weight, 0);
      belief.hypotheses = matching.map((h) => ({
        ...h,
        weight: total > 0 ? h.weight / total : 1 / matching.length,
      }));
    }

    return belief;
  }

  public observeItem(species: string, itemName: string): PokemonBelief {
    const belief = this.initPokemon(species);
    belief.lockedItem = itemName;

    const matching = belief.hypotheses.filter((h) => h.item === itemName);
    if (matching.length > 0) {
      const total = matching.reduce((acc, h) => acc + h.weight, 0);
      belief.hypotheses = matching.map((h) => ({
        ...h,
        weight: total > 0 ? h.weight / total : 1 / matching.length,
      }));
    }

    return belief;
  }

  public observeSpeedOrder(
    species: string,
    opponentMovedFirst: boolean,
    botEffectiveSpeed: number,
    usedPriorityMove = false
  ): PokemonBelief {
    const belief = this.initPokemon(species);
    if (usedPriorityMove) {
      return belief;
    }

    if (opponentMovedFirst) {
      belief.minSpeed = Math.max(belief.minSpeed, botEffectiveSpeed + 1);
    } else {
      const upper = Math.max(1, botEffectiveSpeed);
      belief.maxSpeed =
        belief.maxSpeed === null ? upper : Math.min(belief.maxSpeed, upper);
    }

    return belief;
  }

  public updateFromEvents(
    species: string,
    events: string[],
    botEffectiveSpeed?: number
  ): PokemonBelief {
    const belief = this.initPokemon(species);

    for (const event of events) {
      const lower = event.toLowerCase();

      if (lower.includes("leftovers") || lower.includes("restored a little hp")) {
        this.observeItem(species, "Leftovers");
      }

      if (
        lower.includes("lum berry") ||
        (lower.includes("cured") && lower.includes("status"))
      ) {
        this.observeItem(species, "Lum Berry");
      }

      const moveMatch = event.match(/used\s+([A-Za-z0-9\s\-']+)/i);
      if (moveMatch && moveMatch[1]) {
        this.observeMove(species, moveMatch[1].trim());
      }

      if (
        botEffectiveSpeed !== undefined &&
        lower.includes("moved first") &&
        !lower.includes("priority")
      ) {
        this.observeSpeedOrder(species, true, botEffectiveSpeed, false);
      }
    }

    return belief;
  }
}
