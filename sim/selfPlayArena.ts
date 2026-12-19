import fs from "node:fs";
import path from "node:path";
import { Battle, type PokemonSet, type PRNGSeed } from "@pkmn/sim";
import { MasterBattleAgent } from "../src/expectimaxAgent.js";
import { selectOptimalLead } from "../src/leadSelector.js";
import { filterObservation, type RevealedOpponentInfo } from "../src/observationFilter.js";
import type {
  BattleObservation,
  BotAction,
  BotMode,
  MoveSlot,
  PokemonState,
  SideState,
  StatusCondition,
  TrainerData,
  WeatherType,
} from "../src/types.js";
import { BaselineEmeraldBot } from "./baselineBot.js";

const MAX_TURNS = 150;

function parseArenaCli(): { gamesPerBoss: number; seed: number } {
  let gamesPerBoss = 20;
  let seed = 20261219;
  for (const arg of process.argv.slice(2)) {
    const mg = arg.match(/^--games-per-boss=(\d+)$/);
    if (mg) gamesPerBoss = Math.max(1, Number(mg[1]));
    const ms = arg.match(/^--seed=(\d+)$/);
    if (ms) seed = Number(ms[1]);
  }
  return { gamesPerBoss, seed };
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

function makeBattleSeed(seedNum: number): PRNGSeed {
  const r = createRng(seedNum);
  return [
    Math.floor(r() * 65536),
    Math.floor(r() * 65536),
    Math.floor(r() * 65536),
    Math.floor(r() * 65536),
  ];
}

interface MatchResult {
  mode: BotMode;
  trainerName: string;
  winner: "p1" | "p2" | "draw";
  turns: number;
  looped: boolean;
  timingsMs: number[];
  logLines: string[];
}

function toPokemonSets(trainer: TrainerData): PokemonSet[] {
  return trainer.party.map((mon) => {
    const iv = mon.iv;
    return {
      name: mon.species,
      species: mon.species,
      item: mon.heldItem ?? "",
      ability: "",
      moves: mon.moves,
      nature: "Serious",
      gender: "",
      evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      ivs: { hp: iv, atk: iv, def: iv, spa: iv, spd: iv, spe: iv },
      level: mon.level,
    };
  });
}

function mapSimStatus(status: string): StatusCondition {
  if (status === "par" || status === "slp" || status === "psn" || status === "tox" || status === "brn" || status === "frz") {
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
    ability: mon.getAbility().name || null,
    item: mon.item || null,
    moves,
    boosts: {
      atk: mon.boosts.atk,
      def: mon.boosts.def,
      spa: mon.boosts.spa,
      spd: mon.boosts.spd,
      spe: mon.boosts.spe,
      accuracy: mon.boosts.accuracy,
      evasion: mon.boosts.evasion,
    },
    fainted: mon.fainted,
    isActive,
  };
}

function simSideToState(side: Battle["p1"]): SideState {
  const activeMon = side.active[0] ?? null;
  const party = side.pokemon.map((p) =>
    simPokemonToState(p, activeMon ? p === activeMon : false)
  );
  const active = activeMon ? simPokemonToState(activeMon, true) : null;

  const spikes = side.sideConditions["spikes"];
  const spikesLayers = spikes && typeof spikes.layers === "number" ? spikes.layers : 0;

  return {
    active,
    party,
    spikesLayers,
    reflectTurns: side.sideConditions["reflect"] ? 1 : 0,
    lightScreenTurns: side.sideConditions["lightscreen"] ? 1 : 0,
    safeguardTurns: side.sideConditions["safeguard"] ? 1 : 0,
    mistTurns: side.sideConditions["mist"] ? 1 : 0,
  };
}

function actionToSimChoice(action: BotAction): string {
  if (action.type === "MOVE") {
    return `move ${action.moveIndex + 1}`;
  }
  return `switch ${action.partyIndex + 1}`;
}

function runSingleMatch(
  trainer: TrainerData,
  mode: BotMode,
  captureLog: boolean,
  matchSeed: number
): MatchResult {
  const battle = new Battle({ formatid: "gen3customgame", seed: makeBattleSeed(matchSeed) });
  const team1 = toPokemonSets(trainer);
  const team2 = toPokemonSets(trainer);

  // Use selectOptimalLead for MasterBot
  const tempBattle = new Battle({ formatid: "gen3customgame", seed: makeBattleSeed(matchSeed) });
  tempBattle.setPlayer("p1", { name: "MasterBot", team: team1 });
  tempBattle.setPlayer("p2", { name: "BaselineBot", team: team2 });
  const p1Party = simSideToState(tempBattle.p1).party;
  const p2Party = mode === "OPEN" ? simSideToState(tempBattle.p2).party : null;
  const p2Lead = mode === "OPEN" ? (p2Party?.[0] ?? null) : null;
  const leadIdx = selectOptimalLead(p1Party, p2Lead, mode, "None", p2Party);
  if (leadIdx > 0 && leadIdx < team1.length) {
    const [chosenLead] = team1.splice(leadIdx, 1);
    team1.unshift(chosenLead);
  }

  battle.setPlayer("p1", { name: "MasterBot", team: team1 });
  battle.setPlayer("p2", { name: "BaselineBot", team: team2 });

  const master = new MasterBattleAgent();
  const baseline = new BaselineEmeraldBot(createRng(matchSeed ^ 0x9e3779b9));
  const timingsMs: number[] = [];
  const logLines: string[] = [];
  const revealedSpecies = new Set<string>();
  let pendingEventSpecies: string | null = null;
  let pendingEventMove: string | null = null;

  if (captureLog) {
    logLines.push(`=== ${mode} MODE: ${trainer.name} vs ${trainer.name} ===`);
  }

  let guard = 0;
  while (!battle.ended && battle.turn <= MAX_TURNS && guard < 400) {
    guard++;
    const p1Req = battle.p1.activeRequest;
    const p2Req = battle.p2.activeRequest;

    const p2Active = battle.p2.active[0];
    if (p2Active) {
      revealedSpecies.add(p2Active.species.name);
    }

    const revealedInfo: RevealedOpponentInfo = {
      revealedSpecies,
    };

    if (p1Req && !p1Req.wait) {
      const recentEvents =
        p2Active && pendingEventSpecies === p2Active.species.name && pendingEventMove
          ? [`Foe's ${pendingEventSpecies} used ${pendingEventMove}`]
          : [];
      pendingEventSpecies = null;
      pendingEventMove = null;

      const rawObs: BattleObservation = {
        turn: battle.turn,
        mode,
        weather: mapSimWeather(battle.field.weather),
        forceSwitch: Boolean(p1Req.forceSwitch),
        botSide: simSideToState(battle.p1),
        playerSide: simSideToState(battle.p2),
        recentEvents,
      };

      const filteredObs = filterObservation(rawObs, mode, revealedInfo);
      const t0 = performance.now();
      const action = master.decideAction(filteredObs, { deterministic: true });
      timingsMs.push(performance.now() - t0);

      if (captureLog) {
        const p1Name = battle.p1.active[0]?.species.name ?? "?";
        const p2Name = battle.p2.active[0]?.species.name ?? "?";
        const desc =
          action.type === "MOVE"
            ? `MOVE ${action.moveName}`
            : `SWITCH -> ${action.species}`;
        logLines.push(`[Turn ${battle.turn}] Master(${p1Name}) vs Base(${p2Name}) => ${desc}`);
      }

      const choice = actionToSimChoice(action);
      if (!battle.choose("p1", choice)) {
        battle.choose("p1", "default");
      }
    }

    if (p2Req && !p2Req.wait) {
      const rawObsP2: BattleObservation = {
        turn: battle.turn,
        mode: "OPEN",
        weather: mapSimWeather(battle.field.weather),
        forceSwitch: Boolean(p2Req.forceSwitch),
        botSide: simSideToState(battle.p2),
        playerSide: simSideToState(battle.p1),
        recentEvents: [],
      };
      const action2 = baseline.decideAction(rawObsP2);
      if (action2.type === "MOVE" && p2Active) {
        pendingEventSpecies = p2Active.species.name;
        pendingEventMove = action2.moveName;
      } else {
        pendingEventSpecies = null;
        pendingEventMove = null;
      }
      const choice2 = actionToSimChoice(action2);
      if (!battle.choose("p2", choice2)) {
        battle.choose("p2", "default");
      }
    }
  }

  const looped = !battle.ended && battle.turn >= MAX_TURNS;
  let winner: "p1" | "p2" | "draw" = "draw";
  if (battle.winner === "MasterBot") winner = "p1";
  else if (battle.winner === "BaselineBot") winner = "p2";

  if (captureLog) {
    logLines.push(`Result: winner=${winner}, turns=${battle.turn}`);
  }

  return {
    mode,
    trainerName: trainer.name,
    winner,
    turns: battle.turn,
    looped,
    timingsMs,
    logLines,
  };
}

function main(): void {
  const { gamesPerBoss, seed } = parseArenaCli();
  const trainersPath = path.resolve(process.cwd(), "data/emerald_trainers.json");
  const trainers = JSON.parse(fs.readFileSync(trainersPath, "utf-8")) as TrainerData[];
  const matchesPerMode = gamesPerBoss * trainers.length;

  const results: MatchResult[] = [];
  let sampleOpenLog: string[] = [];
  let sampleBlindLog: string[] = [];
  let matchCounter = 0;

  for (const mode of ["OPEN", "BLIND"] as const) {
    for (let i = 0; i < matchesPerMode; i++) {
      matchCounter++;
      const trainer = trainers[i % trainers.length];
      const capture =
        (mode === "OPEN" && sampleOpenLog.length === 0) ||
        (mode === "BLIND" && sampleBlindLog.length === 0);
      const res = runSingleMatch(trainer, mode, capture, seed + matchCounter);
      results.push(res);

      if (mode === "OPEN" && sampleOpenLog.length === 0) {
        sampleOpenLog = res.logLines;
      }
      if (mode === "BLIND" && sampleBlindLog.length === 0) {
        sampleBlindLog = res.logLines;
      }
    }
  }

  const openRes = results.filter((r) => r.mode === "OPEN");
  const blindRes = results.filter((r) => r.mode === "BLIND");

  const openWins = openRes.filter((r) => r.winner === "p1").length;
  const blindWins = blindRes.filter((r) => r.winner === "p1").length;
  const totalWins = openWins + blindWins;

  const avgTurns =
    results.reduce((s, r) => s + r.turns, 0) / Math.max(1, results.length);
  const loopCount = results.filter((r) => r.looped).length;

  const allTimings = results.flatMap((r) => r.timingsMs).sort((a, b) => a - b);
  const avgMs =
    allTimings.reduce((s, t) => s + t, 0) / Math.max(1, allTimings.length);
  const maxMs = allTimings.length > 0 ? allTimings[allTimings.length - 1] : 0;
  const p99Ms = allTimings.length > 0 ? allTimings[Math.min(allTimings.length - 1, Math.floor(allTimings.length * 0.99))] : 0;

  console.log(`\n================ SELF-PLAY ARENA (${results.length} MATCHES, seed=${seed}) ================`);
  console.log(`OPEN  Mode Win Rate : ${openWins}/${openRes.length} (${((openWins / openRes.length) * 100).toFixed(1)}%)`);
  console.log(`BLIND Mode Win Rate : ${blindWins}/${blindRes.length} (${((blindWins / blindRes.length) * 100).toFixed(1)}%)`);
  console.log(`TOTAL Win Rate      : ${totalWins}/${results.length} (${((totalWins / results.length) * 100).toFixed(1)}%)`);
  console.log(`Average Turns       : ${avgTurns.toFixed(2)}`);
  console.log(`Infinite Loops (>=${MAX_TURNS}): ${loopCount}`);
  console.log(`Think Time (avg/p99/max): ${avgMs.toFixed(2)}ms / ${p99Ms.toFixed(2)}ms / ${maxMs.toFixed(2)}ms`);
  console.log("---------------------------------------------------------------");
  console.log("Per-Trainer Breakdown:");
  for (const t of trainers) {
    const tOpen = openRes.filter((r) => r.trainerName === t.name);
    const tBlind = blindRes.filter((r) => r.trainerName === t.name);
    const tOpenWins = tOpen.filter((r) => r.winner === "p1").length;
    const tBlindWins = tBlind.filter((r) => r.winner === "p1").length;
    const oPct = tOpen.length > 0 ? ((tOpenWins / tOpen.length) * 100).toFixed(0) : "0";
    const bPct = tBlind.length > 0 ? ((tBlindWins / tBlind.length) * 100).toFixed(0) : "0";
    console.log(
      `  ${t.name.padEnd(18)} | OPEN: ${tOpenWins}/${tOpen.length} (${oPct}%) | BLIND: ${tBlindWins}/${tBlind.length} (${bPct}%)`
    );
  }
  console.log("===============================================================\n");

  console.log("--- SAMPLE MATCH 1 (OPEN) ---");
  console.log(sampleOpenLog.slice(0, 15).join("\n"));
  if (sampleOpenLog.length > 15) {
    console.log(`... (${sampleOpenLog.length - 15} more lines)`);
    console.log(sampleOpenLog[sampleOpenLog.length - 1]);
  }

  console.log("\n--- SAMPLE MATCH 2 (BLIND) ---");
  console.log(sampleBlindLog.slice(0, 15).join("\n"));
  if (sampleBlindLog.length > 15) {
    console.log(`... (${sampleBlindLog.length - 15} more lines)`);
    console.log(sampleBlindLog[sampleBlindLog.length - 1]);
  }
}

main();
