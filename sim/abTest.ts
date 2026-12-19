import fs from "node:fs";
import path from "node:path";
import { Battle, type PokemonSet } from "@pkmn/sim";
import { Generations, toID } from "@smogon/calc";
import { MasterBattleAgent } from "../src/expectimaxAgent.js";
import { selectOptimalLead } from "../src/leadSelector.js";
import { filterObservation } from "../src/observationFilter.js";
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

const MAX_TURNS = 150;
const DEFAULT_ALPHAS = [0.2, 0.35, 0.5];

interface MatchSummary {
  group: "emerald" | "ou" | "asym";
  hybridResult: "win" | "loss" | "draw";
  turns: number;
  looped: boolean;
  tieBreakerTriggers: number;
  hybridTimingsMs: number[];
  v1TimingsMs: number[];
}

function parseCli(): {
  mode: "hybrid" | "search-v2" | "s2-vs-s1";
  pairs: number;
  seed: number;
  alphas: number[];
  asymPairs: number;
} {
  let mode: "hybrid" | "search-v2" | "s2-vs-s1" = "hybrid";
  let pairs = 100;
  let seed = 20261219;
  let alphas = [...DEFAULT_ALPHAS];
  let asymPairs = 0;

  for (const arg of process.argv.slice(2)) {
    if (arg === "--mode=search-v2") mode = "search-v2";
    if (arg === "--mode=s2-vs-s1") mode = "s2-vs-s1";
    const mp = arg.match(/^--pairs=(\d+)$/);
    if (mp) pairs = Math.max(2, Number(mp[1]));
    const ms = arg.match(/^--seed=(\d+)$/);
    if (ms) seed = Number(ms[1]);
    const ma = arg.match(/^--alphas=([0-9.,]+)$/);
    if (ma) {
      const parsed = ma[1].split(",").map(Number).filter((n) => Number.isFinite(n));
      if (parsed.length > 0) alphas = parsed;
    }
    const may = arg.match(/^--asym=(\d+)$/);
    if (may) asymPairs = Math.max(0, Number(may[1]));
  }
  return { mode, pairs, seed, alphas, asymPairs };
}

function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng<T>(arr: T[], rng: () => number): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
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

function trainerToSets(trainer: TrainerData): PokemonSet[] {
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

function sampleOuTeam(priors: MetaSetPrior[], size: number, rng: () => number): PokemonSet[] {
  const picked = shuffleWithRng(priors, rng).slice(0, Math.min(size, priors.length));
  return picked.map((entry) => {
    const set = entry.sets[Math.floor(rng() * entry.sets.length)] ?? entry.sets[0];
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

const gen3Calc = Generations.get(3);

function setsToInitialStates(sets: PokemonSet[]): PokemonState[] {
  return sets.map((s, idx) => {
    const sp = gen3Calc.species.get(toID(s.species));
    return {
      species: s.species,
      level: s.level,
      hp: 100,
      maxHp: 100,
      hpPercent: 100,
      status: "none",
      types: sp?.types ? [...sp.types] : ["Normal"],
      boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      ability: s.ability || null,
      item: s.item || null,
      moves: s.moves.map((m) => ({ name: m, pp: 20, maxPp: 20, disabled: false })),
      fainted: false,
      isActive: idx === 0,
    };
  });
}

function runHeadToHead(
  teamHybridIn: PokemonSet[],
  teamV1In: PokemonSet[],
  alpha: number,
  group: "emerald" | "ou" | "asym",
  abMode: "hybrid" | "search-v2" | "s2-vs-s1" = "hybrid"
): MatchSummary {
  const team1 = teamHybridIn.map((s) => ({ ...s, moves: [...s.moves] }));
  const team2 = teamV1In.map((s) => ({ ...s, moves: [...s.moves] }));

  const candSmartLead = process.env.AB_CANDIDATE_SMART_LEAD !== "false";
  const candOppModel = process.env.AB_CANDIDATE_OPP_MODEL === "true";

  process.env.USE_SMART_LEAD =
    (abMode === "search-v2" || abMode === "s2-vs-s1") && candSmartLead ? "true" : "false";
  const lead1 = selectOptimalLead(
    setsToInitialStates(team1),
    setsToInitialStates(team2)[0] ?? null,
    (abMode === "search-v2" || abMode === "s2-vs-s1") && candSmartLead ? "OPEN" : "BLIND",
    "None",
    (abMode === "search-v2" || abMode === "s2-vs-s1") && candSmartLead ? setsToInitialStates(team2) : null
  );
  if (lead1 > 0 && lead1 < team1.length) {
    const [picked] = team1.splice(lead1, 1);
    team1.unshift(picked);
  }
  process.env.USE_SMART_LEAD = "false";
  const lead2 = selectOptimalLead(setsToInitialStates(team2), null, "BLIND");
  if (lead2 > 0 && lead2 < team2.length) {
    const [picked] = team2.splice(lead2, 1);
    team2.unshift(picked);
  }

  const battle = new Battle({ formatid: "gen3customgame" });
  battle.setPlayer("p1", { name: "HybridBot", team: team1 });
  battle.setPlayer("p2", { name: "ExpectimaxV1", team: team2 });

  const hybridAgent = new MasterBattleAgent();
  const v1Agent = new MasterBattleAgent();
  const hybridTimingsMs: number[] = [];
  const v1TimingsMs: number[] = [];
  let lastP1Move: string | null = null;
  let lastP2Move: string | null = null;

  let guard = 0;
  while (!battle.ended && battle.turn <= MAX_TURNS && guard < 400) {
    guard++;
    const p1Req = battle.p1.activeRequest;
    const p2Req = battle.p2.activeRequest;

    if (p1Req && !p1Req.wait) {
      const p2ActiveName = battle.p2.active[0]?.species.name;
      const obs1 = filterObservation(
        {
          turn: battle.turn,
          mode: "OPEN",
          weather: mapSimWeather(battle.field.weather),
          forceSwitch: Boolean(p1Req.forceSwitch),
          botSide: simSideToState(battle.p1),
          playerSide: simSideToState(battle.p2),
          recentEvents: lastP2Move && p2ActiveName ? [`Foe's ${p2ActiveName} used ${lastP2Move}`] : [],
        },
        "OPEN"
      );
      lastP2Move = null;

      if (abMode === "search-v2" || abMode === "s2-vs-s1") {
        process.env.USE_VALUE_NET = "false";
        process.env.USE_DEEP_SEARCH = "true";
        process.env.USE_OPPONENT_MODEL = candOppModel ? "true" : "false";
      } else {
        process.env.USE_VALUE_NET = "true";
        process.env.VALUE_NET_MODE = process.env.VALUE_NET_MODE ?? "tiebreaker";
        process.env.VALUE_NET_ALPHA = String(alpha);
        process.env.USE_DEEP_SEARCH = "false";
        process.env.USE_OPPONENT_MODEL = "false";
      }
      const t0 = performance.now();
      const action1 = hybridAgent.decideAction(obs1, { deterministic: true });
      hybridTimingsMs.push(performance.now() - t0);
      lastP1Move = action1.type === "MOVE" ? action1.moveName : null;

      if (!battle.choose("p1", actionToSimChoice(action1))) {
        battle.choose("p1", "default");
      }
    }

    if (p2Req && !p2Req.wait) {
      const p1ActiveName = battle.p1.active[0]?.species.name;
      const obs2 = filterObservation(
        {
          turn: battle.turn,
          mode: "OPEN",
          weather: mapSimWeather(battle.field.weather),
          forceSwitch: Boolean(p2Req.forceSwitch),
          botSide: simSideToState(battle.p2),
          playerSide: simSideToState(battle.p1),
          recentEvents: lastP1Move && p1ActiveName ? [`Foe's ${p1ActiveName} used ${lastP1Move}`] : [],
        },
        "OPEN"
      );
      lastP1Move = null;

      process.env.USE_VALUE_NET = "false";
      process.env.USE_DEEP_SEARCH = abMode === "s2-vs-s1" ? "true" : "false";
      process.env.USE_OPPONENT_MODEL = "false";
      const t0 = performance.now();
      const action2 = v1Agent.decideAction(obs2, { deterministic: true });
      v1TimingsMs.push(performance.now() - t0);
      lastP2Move = action2.type === "MOVE" ? action2.moveName : null;

      if (!battle.choose("p2", actionToSimChoice(action2))) {
        battle.choose("p2", "default");
      }
    }
  }

  const hybridResult: "win" | "loss" | "draw" =
    battle.winner === "HybridBot"
      ? "win"
      : battle.winner === "ExpectimaxV1"
        ? "loss"
        : "draw";

  return {
    group,
    hybridResult,
    turns: battle.turn,
    looped: battle.turn >= MAX_TURNS && !battle.ended,
    tieBreakerTriggers: hybridAgent.getTieBreakerTriggers(),
    hybridTimingsMs,
    v1TimingsMs,
  };
}

function summarizeGroup(items: MatchSummary[]): {
  wins: number;
  losses: number;
  draws: number;
  winRatePct: string;
} {
  const wins = items.filter((r) => r.hybridResult === "win").length;
  const losses = items.filter((r) => r.hybridResult === "loss").length;
  const draws = items.filter((r) => r.hybridResult === "draw").length;
  const decisive = wins + losses;
  const winRatePct = decisive > 0 ? ((wins / decisive) * 100).toFixed(1) : "0.0";
  return { wins, losses, draws, winRatePct };
}

function calcLatencyStats(times: number[]): { avg: string; p99: string; max: string } {
  if (times.length === 0) return { avg: "0.00", p99: "0.00", max: "0.00" };
  const sorted = [...times].sort((a, b) => a - b);
  const avg = (sorted.reduce((s, t) => s + t, 0) / sorted.length).toFixed(2);
  const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))].toFixed(2);
  const max = sorted[sorted.length - 1].toFixed(2);
  return { avg, p99, max };
}

function main(): void {
  const { mode: abMode, pairs: numPairs, seed, alphas, asymPairs } = parseCli();
  const trainersPath = path.resolve(process.cwd(), "data/emerald_trainers.json");
  const priorsPath = path.resolve(process.cwd(), "data/gen3_meta_priors.json");
  const trainers = JSON.parse(fs.readFileSync(trainersPath, "utf8")) as TrainerData[];
  const priors = JSON.parse(fs.readFileSync(priorsPath, "utf8")) as MetaSetPrior[];

  const rng = createRng(seed);
  const pairs: Array<{ group: "emerald" | "ou"; teamA: PokemonSet[]; teamB: PokemonSet[] }> = [];

  for (let i = 0; i < numPairs; i++) {
    if (i % 2 === 0) {
      pairs.push({
        group: "ou",
        teamA: sampleOuTeam(priors, 6, rng),
        teamB: sampleOuTeam(priors, 6, rng),
      });
    } else {
      const eligible = trainers.filter((t) => t.party.length >= 2);
      const tA = eligible[Math.floor(rng() * eligible.length)];
      const avgLv = tA.party.reduce((s, p) => s + p.level, 0) / tA.party.length;
      const close = eligible.filter((t) => {
        const avg = t.party.reduce((s, p) => s + p.level, 0) / t.party.length;
        return Math.abs(avg - avgLv) <= 6;
      });
      const tB = close.length > 0 ? close[Math.floor(rng() * close.length)] : tA;
      let teamA = shuffleWithRng(trainerToSets(tA), rng);
      let teamB = shuffleWithRng(trainerToSets(tB), rng);
      const sizes = [2, 3, 4, 6];
      const sz = sizes[Math.floor(rng() * sizes.length)];
      if (sz < teamA.length && sz < teamB.length) {
        teamA = teamA.slice(0, sz);
        teamB = teamB.slice(0, sz);
      }
      pairs.push({ group: "emerald", teamA, teamB });
    }
  }

  const label =
    abMode === "s2-vs-s1"
      ? "S2 (full) vs S1.1 (search-only)"
      : abMode === "search-v2"
        ? "S2 (v2-full) vs Expectimax v1"
        : "Hybrid vs Expectimax v1";
  const runAlphas = abMode === "search-v2" || abMode === "s2-vs-s1" ? [0] : alphas;
  console.log(`\n=== HEAD-TO-HEAD A/B TEST: ${label} (seed=${seed}, ${numPairs} mirrored pairs = ${numPairs * 2} matches) ===\n`);

  for (const alpha of runAlphas) {
    const results: MatchSummary[] = [];
    for (const pair of pairs) {
      results.push(runHeadToHead(pair.teamA, pair.teamB, alpha, pair.group, abMode));
      results.push(runHeadToHead(pair.teamB, pair.teamA, alpha, pair.group, abMode));
    }

    const total = summarizeGroup(results);
    const em = summarizeGroup(results.filter((r) => r.group === "emerald"));
    const ou = summarizeGroup(results.filter((r) => r.group === "ou"));
    const avgTurns = (results.reduce((s, r) => s + r.turns, 0) / results.length).toFixed(2);
    const loops = results.filter((r) => r.looped).length;
    const tbTotal = results.reduce((s, r) => s + r.tieBreakerTriggers, 0);
    const hStats = calcLatencyStats(results.flatMap((r) => r.hybridTimingsMs));
    const vStats = calcLatencyStats(results.flatMap((r) => r.v1TimingsMs));
    const tag = abMode === "s2-vs-s1" ? "[S2-vs-S1]" : abMode === "search-v2" ? "[S2-vs-v1]" : `[alpha=${alpha.toFixed(2)}]`;

    console.log(
      `${tag} W/L/D = ${total.wins}/${total.losses}/${total.draws} | ` +
        `WinRate = ${total.winRatePct}% | ` +
        `Emerald=${em.winRatePct}% (${em.wins}/${em.losses}) | ` +
        `OU_6v6=${ou.winRatePct}% (${ou.wins}/${ou.losses}) | ` +
        `tb=${tbTotal} | avgTurns=${avgTurns}, loops=${loops} | ` +
        `Candidate avg=${hStats.avg}ms p99=${hStats.p99}ms max=${hStats.max}ms vs v1 avg=${vStats.avg}ms`
    );
  }

  if (asymPairs > 0) {
    console.log(`\n=== ASYMMETRIC DISADVANTAGED TRAINER CHECK (3v6 / 4v6 / 5v6, ${asymPairs} pairs) ===\n`);
    const asymList: Array<{ smallTeam: PokemonSet[]; fullTeam: PokemonSet[] }> = [];
    for (let i = 0; i < asymPairs; i++) {
      const smallSize = [3, 4, 5][i % 3];
      asymList.push({
        smallTeam: sampleOuTeam(priors, smallSize, rng),
        fullTeam: sampleOuTeam(priors, 6, rng),
      });
    }
    for (const alpha of runAlphas) {
      let candSmallWins = 0;
      let v1SmallWins = 0;
      const candTimings: number[] = [];
      for (const item of asymList) {
        const rC = runHeadToHead(item.smallTeam, item.fullTeam, alpha, "asym", abMode);
        if (rC.hybridResult === "win") candSmallWins++;
        candTimings.push(...rC.hybridTimingsMs);
        const rV = runHeadToHead(item.fullTeam, item.smallTeam, alpha, "asym", abMode);
        if (rV.hybridResult === "loss") v1SmallWins++;
      }
      const st = calcLatencyStats(candTimings);
      const tag = abMode === "s2-vs-s1" ? "S2-vs-S1" : abMode === "search-v2" ? "S2-vs-v1" : `alpha=${alpha.toFixed(2)}`;
      console.log(
        `[Asym 3v6/4v6/5v6 ${tag}] Candidate(small)=${candSmallWins}/${asymPairs} (${((candSmallWins / asymPairs) * 100).toFixed(1)}%) vs v1(small)=${v1SmallWins}/${asymPairs} (${((v1SmallWins / asymPairs) * 100).toFixed(1)}%) | avg=${st.avg}ms p99=${st.p99}ms max=${st.max}ms`
      );
    }
  }
}

main();
