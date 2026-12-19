import fs from "node:fs";
import path from "node:path";
import { Battle, type PokemonSet } from "@pkmn/sim";
import { MasterBattleAgent } from "../src/expectimaxAgent.js";
import { selectOptimalLead } from "../src/leadSelector.js";
import { filterObservation } from "../src/observationFilter.js";
import { extractBattleFeatures, FEATURE_DIM } from "../src/stateFeatures.js";
import type {
  BattleObservation,
  BotAction,
  MetaSetPrior,
  MoveSlot,
  PokemonState,
  SideState,
  StatusCondition,
  TrainerData,
  WeatherType,
} from "../src/types.js";

interface DatasetSample {
  matchId: number;
  turn: number;
  side: "p1" | "p2";
  features: number[];
  outcome: 0 | 1;
}

interface PendingSample {
  turn: number;
  side: "p1" | "p2";
  features: number[];
}

const MAX_TURNS = 100;

function parseMatchCount(): number {
  for (const arg of process.argv.slice(2)) {
    const m = arg.match(/^--matches=(\d+)$/);
    if (m) {
      return Math.max(1, Number(m[1]));
    }
  }
  return 500;
}

function mapSimStatus(status: string): StatusCondition {
  if (
    status === "par" ||
    status === "slp" ||
    status === "psn" ||
    status === "tox" ||
    status === "brn" ||
    status === "frz"
  ) {
    return status;
  }
  return "none";
}

function mapSimWeather(weather: string): WeatherType {
  if (weather === "SunnyDay" || weather === "DesolateLand") return "Sun";
  if (weather === "RainDance" || weather === "PrimordialSea") return "Rain";
  if (weather === "Sandstorm") return "Sand";
  if (weather === "Hail") return "Hail";
  return "None";
}

function simPokemonToState(
  mon: Battle["p1"]["pokemon"][number],
  isActive: boolean
): PokemonState {
  const hpPercent =
    mon.maxhp > 0 ? Math.max(0, Math.round((mon.hp / mon.maxhp) * 100)) : 0;
  const moves: MoveSlot[] = mon.moveSlots.map((slot) => ({
    name: slot.move,
    pp: slot.pp,
    maxPp: slot.maxpp,
    disabled: slot.disabled,
  }));

  return {
    species: mon.species.name,
    level: mon.level,
    hp: mon.hp,
    maxHp: mon.maxhp,
    hpPercent,
    status: mapSimStatus(mon.status),
    types: [...mon.types],
    boosts: {
      atk: mon.boosts.atk,
      def: mon.boosts.def,
      spa: mon.boosts.spa,
      spd: mon.boosts.spd,
      spe: mon.boosts.spe,
    },
    ability: mon.ability || null,
    item: mon.item || null,
    moves,
    fainted: mon.fainted,
    isActive,
  };
}

function simSideToState(side: Battle["p1"]): SideState {
  const activeMon = side.active[0];
  const party = side.pokemon.map((p) => simPokemonToState(p, p === activeMon));
  const active = activeMon ? simPokemonToState(activeMon, true) : null;

  const sideCond = side.sideConditions;
  const spikesLayers = sideCond["spikes"] ? Number(sideCond["spikes"].layers ?? 1) : 0;
  const reflectTurns = sideCond["reflect"] ? Number(sideCond["reflect"].duration ?? 1) : 0;
  const lightScreenTurns = sideCond["lightscreen"]
    ? Number(sideCond["lightscreen"].duration ?? 1)
    : 0;

  return {
    active,
    party,
    spikesLayers,
    reflectTurns,
    lightScreenTurns,
  };
}

function actionToSimChoice(action: BotAction): string {
  if (action.type === "MOVE") {
    return `move ${action.moveIndex + 1}`;
  }
  return `switch ${action.partyIndex + 1}`;
}

function trainerToPokemonSets(trainer: TrainerData): PokemonSet[] {
  return trainer.party.map((mon) => ({
    name: mon.species,
    species: mon.species,
    item: mon.heldItem ?? "",
    ability: "",
    moves: mon.moves,
    nature: "Serious",
    gender: "",
    evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    ivs: { hp: mon.iv, atk: mon.iv, def: mon.iv, spa: mon.iv, spd: mon.iv, spe: mon.iv },
    level: mon.level,
  }));
}

function sampleOuTeam(priors: MetaSetPrior[], size: number): PokemonSet[] {
  const shuffled = [...priors].sort(() => Math.random() - 0.5);
  const picked = shuffled.slice(0, Math.min(size, shuffled.length));
  return picked.map((entry) => {
    const set =
      entry.sets[Math.floor(Math.random() * entry.sets.length)] ?? entry.sets[0];
    return {
      name: entry.species,
      species: entry.species,
      item: set.item,
      ability: set.ability,
      moves: [...set.moves],
      nature: set.nature,
      gender: "",
      evs: { ...set.evs },
      ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
      level: 100,
    };
  });
}

function pickRandomTeamPair(
  trainers: TrainerData[],
  priors: MetaSetPrior[]
): { team1: PokemonSet[]; team2: PokemonSet[] } {
  const useOu = Math.random() < 0.5 && priors.length >= 2;
  const sizes = [2, 3, 4, 6];
  const size = sizes[Math.floor(Math.random() * sizes.length)];

  if (useOu) {
    return {
      team1: sampleOuTeam(priors, size),
      team2: sampleOuTeam(priors, size),
    };
  }

  const eligible = trainers.filter((t) => t.party.length >= 2);
  const t1Data = eligible[Math.floor(Math.random() * eligible.length)];
  // Either mirror match or another trainer with close average level
  const avgLv1 = t1Data.party.reduce((s, p) => s + p.level, 0) / t1Data.party.length;
  const closeTrainers = eligible.filter((t) => {
    const avg = t.party.reduce((s, p) => s + p.level, 0) / t.party.length;
    return Math.abs(avg - avgLv1) <= 6;
  });
  const t2Data =
    closeTrainers.length > 0 && Math.random() < 0.5
      ? closeTrainers[Math.floor(Math.random() * closeTrainers.length)]
      : t1Data;

  let team1 = trainerToPokemonSets(t1Data);
  let team2 = trainerToPokemonSets(t2Data);

  // Shuffle order for diverse lead matchups
  team1 = [...team1].sort(() => Math.random() - 0.5);
  team2 = [...team2].sort(() => Math.random() - 0.5);

  if (size < team1.length && size < team2.length && Math.random() < 0.4) {
    team1 = team1.slice(0, size);
    team2 = team2.slice(0, size);
  }

  return { team1, team2 };
}

function setsToInitialStates(sets: PokemonSet[]): PokemonState[] {
  return sets.map((s, idx) => ({
    species: s.species,
    level: s.level,
    hp: 100,
    maxHp: 100,
    hpPercent: 100,
    status: "none",
    types: ["Normal"],
    boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    ability: s.ability || null,
    item: s.item || null,
    moves: s.moves.map((m) => ({ name: m, pp: 20, maxPp: 20, disabled: false })),
    fainted: false,
    isActive: idx === 0,
  }));
}

function runSelfPlayMatch(
  matchId: number,
  team1In: PokemonSet[],
  team2In: PokemonSet[]
): DatasetSample[] {
  const team1 = [...team1In];
  const team2 = [...team2In];

  const lead1 = selectOptimalLead(setsToInitialStates(team1), null, "BLIND");
  if (lead1 > 0 && lead1 < team1.length) {
    const [picked] = team1.splice(lead1, 1);
    team1.unshift(picked);
  }
  const lead2 = selectOptimalLead(setsToInitialStates(team2), null, "BLIND");
  if (lead2 > 0 && lead2 < team2.length) {
    const [picked] = team2.splice(lead2, 1);
    team2.unshift(picked);
  }

  const battle = new Battle({ formatid: "gen3customgame" });
  battle.setPlayer("p1", { name: "BotP1", team: team1 });
  battle.setPlayer("p2", { name: "BotP2", team: team2 });

  const agent1 = new MasterBattleAgent();
  const agent2 = new MasterBattleAgent();
  const pending: PendingSample[] = [];

  let guard = 0;
  while (!battle.ended && battle.turn <= MAX_TURNS && guard < 350) {
    guard++;
    const p1Req = battle.p1.activeRequest;
    const p2Req = battle.p2.activeRequest;

    if (p1Req && !p1Req.wait) {
      const rawObs1: BattleObservation = {
        turn: battle.turn,
        mode: "OPEN",
        weather: mapSimWeather(battle.field.weather),
        forceSwitch: Boolean(p1Req.forceSwitch),
        botSide: simSideToState(battle.p1),
        playerSide: simSideToState(battle.p2),
        recentEvents: [],
      };
      const obs1 = filterObservation(rawObs1, "OPEN");
      if (!obs1.forceSwitch && obs1.turn >= 1) {
        pending.push({
          turn: obs1.turn,
          side: "p1",
          features: extractBattleFeatures(obs1),
        });
      }

      let action1 = agent1.decideAction(obs1, { deterministic: false });
      // Light epsilon noise in turns 1-3 for trajectory diversity
      if (!obs1.forceSwitch && obs1.turn <= 3 && Math.random() < 0.15) {
        const moves = (obs1.botSide.active?.moves ?? [])
          .map((m, idx) => ({ m, idx: idx as 0 | 1 | 2 | 3 }))
          .filter((x) => x.m.pp > 0 && !x.m.disabled);
        if (moves.length > 1) {
          const pick = moves[Math.floor(Math.random() * moves.length)];
          action1 = { type: "MOVE", moveIndex: pick.idx, moveName: pick.m.name };
        }
      }

      if (!battle.choose("p1", actionToSimChoice(action1))) {
        battle.choose("p1", "default");
      }
    }

    if (p2Req && !p2Req.wait) {
      const rawObs2: BattleObservation = {
        turn: battle.turn,
        mode: "OPEN",
        weather: mapSimWeather(battle.field.weather),
        forceSwitch: Boolean(p2Req.forceSwitch),
        botSide: simSideToState(battle.p2),
        playerSide: simSideToState(battle.p1),
        recentEvents: [],
      };
      const obs2 = filterObservation(rawObs2, "OPEN");
      if (!obs2.forceSwitch && obs2.turn >= 1) {
        pending.push({
          turn: obs2.turn,
          side: "p2",
          features: extractBattleFeatures(obs2),
        });
      }

      let action2 = agent2.decideAction(obs2, { deterministic: false });
      if (!obs2.forceSwitch && obs2.turn <= 3 && Math.random() < 0.15) {
        const moves = (obs2.botSide.active?.moves ?? [])
          .map((m, idx) => ({ m, idx: idx as 0 | 1 | 2 | 3 }))
          .filter((x) => x.m.pp > 0 && !x.m.disabled);
        if (moves.length > 1) {
          const pick = moves[Math.floor(Math.random() * moves.length)];
          action2 = { type: "MOVE", moveIndex: pick.idx, moveName: pick.m.name };
        }
      }

      if (!battle.choose("p2", actionToSimChoice(action2))) {
        battle.choose("p2", "default");
      }
    }
  }

  if (battle.winner !== "BotP1" && battle.winner !== "BotP2") {
    return [];
  }

  const p1Won = battle.winner === "BotP1";
  return pending.map((item) => ({
    matchId,
    turn: item.turn,
    side: item.side,
    features: item.features,
    outcome: item.side === "p1" ? (p1Won ? 1 : 0) : p1Won ? 0 : 1,
  }));
}

function main(): void {
  const numMatches = parseMatchCount();
  const trainersPath = path.resolve(process.cwd(), "data/emerald_trainers.json");
  const priorsPath = path.resolve(process.cwd(), "data/gen3_meta_priors.json");
  const outPath = path.resolve(process.cwd(), "data/hybrid_dataset.jsonl");

  const trainers = JSON.parse(fs.readFileSync(trainersPath, "utf8")) as TrainerData[];
  const priors = JSON.parse(fs.readFileSync(priorsPath, "utf8")) as MetaSetPrior[];

  const t0 = performance.now();
  const stream = fs.createWriteStream(outPath, { encoding: "utf8" });

  let totalSamples = 0;
  let decisiveMatches = 0;

  for (let i = 1; i <= numMatches; i++) {
    const { team1, team2 } = pickRandomTeamPair(trainers, priors);
    const samples = runSelfPlayMatch(i, team1, team2);
    if (samples.length > 0) {
      decisiveMatches++;
      for (const s of samples) {
        stream.write(JSON.stringify(s) + "\n");
        totalSamples++;
      }
    }

    if (i % 50 === 0 || i === numMatches) {
      const elapsedSec = Math.max(0.001, (performance.now() - t0) / 1000);
      const rate = (i / elapsedSec).toFixed(1);
      console.log(
        `[gen:data] Progress ${i}/${numMatches} matches (${decisiveMatches} decisive, ${totalSamples} samples, ${rate} matches/s)`
      );
    }
  }

  stream.end(() => {
    const elapsedSec = ((performance.now() - t0) / 1000).toFixed(2);
    console.log(
      `[gen:data] Done! Wrote ${totalSamples} samples (FEATURE_DIM=${FEATURE_DIM}) from ${decisiveMatches}/${numMatches} matches to ${outPath} in ${elapsedSec}s.`
    );
  });
}

main();
