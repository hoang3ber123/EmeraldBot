import fs from "node:fs";
import path from "node:path";
import { Battle, type PRNGSeed, type PokemonSet } from "@pkmn/sim";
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

type AiKind = "normal" | "v1" | "v2";
type AiPairKey = "v1_vs_normal" | "v2_vs_normal" | "v2_vs_v1";

interface E4Trainer extends TrainerData {
  shortName: string;
}

interface GauntletMatchResult {
  pairKey: AiPairKey;
  mode: BotMode;
  trainerA: string;
  trainerB: string;
  winner: "A" | "B" | "draw";
  turns: number;
  looped: boolean;
}

function parseCli(): {
  games: number;
  seed: number;
  stevenMirror: boolean;
  level50: boolean;
} {
  let games = 10;
  let seed = 20261219;
  let stevenMirror = true;
  let level50 = false;

  for (const arg of process.argv.slice(2)) {
    const mg = arg.match(/^--games=(\d+)$/);
    if (mg) games = Math.max(2, Number(mg[1]));
    const ms = arg.match(/^--seed=(\d+)$/);
    if (ms) seed = Number(ms[1]);
    if (arg === "--steven-mirror=false") stevenMirror = false;
    if (arg === "--level50=true") level50 = true;
  }
  return { games, seed, stevenMirror, level50 };
}

function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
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

function toPokemonSets(trainer: TrainerData, level50: boolean): PokemonSet[] {
  return trainer.party.map((mon) => ({
    name: mon.species,
    species: mon.species,
    item: mon.heldItem ?? "",
    ability: "",
    moves: [...mon.moves],
    nature: "Serious",
    gender: "",
    evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    ivs: { hp: mon.iv, atk: mon.iv, def: mon.iv, spa: mon.iv, spd: mon.iv, spe: mon.iv },
    level: level50 ? 50 : mon.level,
  }));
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
  if (action.type === "MOVE") return `move ${action.moveIndex + 1}`;
  return `switch ${action.partyIndex + 1}`;
}

function applyAiFlags(kind: AiKind): void {
  process.env.USE_VALUE_NET = "false";
  process.env.USE_OPPONENT_MODEL = "false";
  if (kind === "v2") {
    process.env.USE_DEEP_SEARCH = "true";
    process.env.USE_SMART_LEAD = "true";
  } else {
    process.env.USE_DEEP_SEARCH = "false";
    process.env.USE_SMART_LEAD = "false";
  }
}

interface SideController {
  kind: AiKind;
  agent: MasterBattleAgent | null;
  baseline: BaselineEmeraldBot | null;
  revealedSpecies: Set<string>;
  pendingOppSpecies: string | null;
  pendingOppMove: string | null;
}

function createController(kind: AiKind, rngSeed: number): SideController {
  return {
    kind,
    agent: kind === "normal" ? null : new MasterBattleAgent(),
    baseline: kind === "normal" ? new BaselineEmeraldBot(createRng(rngSeed)) : null,
    revealedSpecies: new Set<string>(),
    pendingOppSpecies: null,
    pendingOppMove: null,
  };
}

function chooseLeadForKind(
  kind: AiKind,
  myTeam: PokemonSet[],
  oppTeam: PokemonSet[],
  mode: BotMode,
  matchSeed: number
): void {
  if (kind === "normal") return;
  const tb = new Battle({ formatid: "gen3customgame", seed: makeBattleSeed(matchSeed) });
  tb.setPlayer("p1", { name: "MySide", team: myTeam });
  tb.setPlayer("p2", { name: "OppSide", team: oppTeam });
  const myParty = simSideToState(tb.p1).party;
  const oppParty = mode === "OPEN" ? simSideToState(tb.p2).party : null;
  const oppLead = mode === "OPEN" ? (oppParty?.[0] ?? null) : null;

  applyAiFlags(kind);
  const idx = selectOptimalLead(myParty, oppLead, mode, "None", oppParty);
  if (idx > 0 && idx < myTeam.length) {
    const [picked] = myTeam.splice(idx, 1);
    myTeam.unshift(picked);
  }
}

function runGauntletMatch(
  pairKey: AiPairKey,
  aiA: AiKind,
  aiB: AiKind,
  trainerA: E4Trainer,
  trainerB: E4Trainer,
  mode: BotMode,
  aIsP1: boolean,
  matchSeed: number,
  level50: boolean
): GauntletMatchResult {
  const teamA = toPokemonSets(trainerA, level50);
  const teamB = toPokemonSets(trainerB, level50);

  chooseLeadForKind(aiA, teamA, teamB, mode, matchSeed ^ 0x1111);
  chooseLeadForKind(aiB, teamB, teamA, mode, matchSeed ^ 0x2222);

  const p1Kind = aIsP1 ? aiA : aiB;
  const p2Kind = aIsP1 ? aiB : aiA;
  const p1Team = aIsP1 ? teamA : teamB;
  const p2Team = aIsP1 ? teamB : teamA;

  const battle = new Battle({ formatid: "gen3customgame", seed: makeBattleSeed(matchSeed) });
  battle.setPlayer("p1", { name: "SideP1", team: p1Team });
  battle.setPlayer("p2", { name: "SideP2", team: p2Team });

  const ctrl1 = createController(p1Kind, matchSeed ^ 0x9e3779b9);
  const ctrl2 = createController(p2Kind, matchSeed ^ 0x7f4a7c15);

  let guard = 0;
  while (!battle.ended && battle.turn <= MAX_TURNS && guard < 400) {
    guard++;
    const p1Req = battle.p1.activeRequest;
    const p2Req = battle.p2.activeRequest;
    const p1Active = battle.p1.active[0];
    const p2Active = battle.p2.active[0];

    if (p2Active) ctrl1.revealedSpecies.add(p2Active.species.name);
    if (p1Active) ctrl2.revealedSpecies.add(p1Active.species.name);

    let p1Action: BotAction | null = null;
    let p2Action: BotAction | null = null;

    if (p1Req && !p1Req.wait) {
      const recentEvents =
        p2Active && ctrl1.pendingOppSpecies === p2Active.species.name && ctrl1.pendingOppMove
          ? [`Foe's ${ctrl1.pendingOppSpecies} used ${ctrl1.pendingOppMove}`]
          : [];
      ctrl1.pendingOppSpecies = null;
      ctrl1.pendingOppMove = null;

      const rawObs: BattleObservation = {
        turn: battle.turn,
        mode: ctrl1.kind === "normal" ? "OPEN" : mode,
        weather: mapSimWeather(battle.field.weather),
        forceSwitch: Boolean(p1Req.forceSwitch),
        botSide: simSideToState(battle.p1),
        playerSide: simSideToState(battle.p2),
        recentEvents,
      };
      if (ctrl1.baseline) {
        p1Action = ctrl1.baseline.decideAction(rawObs);
      } else if (ctrl1.agent) {
        const rev: RevealedOpponentInfo = { revealedSpecies: ctrl1.revealedSpecies };
        const obs = filterObservation(rawObs, mode, rev);
        applyAiFlags(ctrl1.kind);
        p1Action = ctrl1.agent.decideAction(obs, { deterministic: true });
      }
    }

    if (p2Req && !p2Req.wait) {
      const recentEvents =
        p1Active && ctrl2.pendingOppSpecies === p1Active.species.name && ctrl2.pendingOppMove
          ? [`Foe's ${ctrl2.pendingOppSpecies} used ${ctrl2.pendingOppMove}`]
          : [];
      ctrl2.pendingOppSpecies = null;
      ctrl2.pendingOppMove = null;

      const rawObs: BattleObservation = {
        turn: battle.turn,
        mode: ctrl2.kind === "normal" ? "OPEN" : mode,
        weather: mapSimWeather(battle.field.weather),
        forceSwitch: Boolean(p2Req.forceSwitch),
        botSide: simSideToState(battle.p2),
        playerSide: simSideToState(battle.p1),
        recentEvents,
      };
      if (ctrl2.baseline) {
        p2Action = ctrl2.baseline.decideAction(rawObs);
      } else if (ctrl2.agent) {
        const rev: RevealedOpponentInfo = { revealedSpecies: ctrl2.revealedSpecies };
        const obs = filterObservation(rawObs, mode, rev);
        applyAiFlags(ctrl2.kind);
        p2Action = ctrl2.agent.decideAction(obs, { deterministic: true });
      }
    }

    if (p1Action) {
      if (p1Action.type === "MOVE" && p1Active) {
        ctrl2.pendingOppSpecies = p1Active.species.name;
        ctrl2.pendingOppMove = p1Action.moveName;
      }
      if (!battle.choose("p1", actionToSimChoice(p1Action))) {
        battle.choose("p1", "default");
      }
    }
    if (p2Action) {
      if (p2Action.type === "MOVE" && p2Active) {
        ctrl1.pendingOppSpecies = p2Active.species.name;
        ctrl1.pendingOppMove = p2Action.moveName;
      }
      if (!battle.choose("p2", actionToSimChoice(p2Action))) {
        battle.choose("p2", "default");
      }
    }
  }

  const looped = !battle.ended && battle.turn >= MAX_TURNS;
  let winner: "A" | "B" | "draw" = "draw";
  if (battle.winner === "SideP1") winner = aIsP1 ? "A" : "B";
  else if (battle.winner === "SideP2") winner = aIsP1 ? "B" : "A";

  return {
    pairKey,
    mode,
    trainerA: trainerA.shortName,
    trainerB: trainerB.shortName,
    winner,
    turns: battle.turn,
    looped,
  };
}

interface SummaryStats {
  wins: number;
  losses: number;
  draws: number;
  loops: number;
  winPct: string;
  avgTurns: string;
}

function summarize(rows: GauntletMatchResult[]): SummaryStats {
  const wins = rows.filter((r) => r.winner === "A").length;
  const losses = rows.filter((r) => r.winner === "B").length;
  const draws = rows.filter((r) => r.winner === "draw").length;
  const loops = rows.filter((r) => r.looped).length;
  const decisive = wins + losses;
  const winPct = decisive > 0 ? ((wins / decisive) * 100).toFixed(1) : "0.0";
  const avgTurns =
    rows.length > 0
      ? (rows.reduce((s, r) => s + r.turns, 0) / rows.length).toFixed(1)
      : "0.0";
  return { wins, losses, draws, loops, winPct, avgTurns };
}

function formatMatrix(
  title: string,
  names: string[],
  rows: GauntletMatchResult[]
): string[] {
  const out: string[] = [];
  out.push(`### ${title}`);
  out.push(`| A \\ B | ${names.join(" | ")} |`);
  out.push(`|---|${names.map(() => "---").join("|")}|`);
  for (const rName of names) {
    const cells = names.map((cName) => {
      const sub = rows.filter((r) => r.trainerA === rName && r.trainerB === cName);
      const st = summarize(sub);
      return `${st.winPct}% (${st.wins}-${st.losses})`;
    });
    out.push(`| **${rName}** | ${cells.join(" | ")} |`);
  }
  out.push("");
  return out;
}

function main(): void {
  const { games, seed, stevenMirror, level50 } = parseCli();

  const e4Raw = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), "data/emerald_e4_teams.json"), "utf-8")
  ) as E4Trainer[];
  const trainersRaw = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), "data/emerald_trainers.json"), "utf-8")
  ) as TrainerData[];

  const wallaceRaw = trainersRaw.find((t) => t.id === "sParty_Wallace");
  const stevenRaw = trainersRaw.find((t) => t.id === "sParty_Steven");
  if (!wallaceRaw || !stevenRaw) {
    throw new Error("Missing Wallace or Steven in data/emerald_trainers.json");
  }

  const gauntletRoster: E4Trainer[] = [
    ...e4Raw,
    { ...wallaceRaw, shortName: "Wallace" },
  ];
  const stevenTrainer: E4Trainer = { ...stevenRaw, shortName: "Steven" };
  const names = gauntletRoster.map((t) => t.shortName);

  const aiPairs: Array<{ key: AiPairKey; label: string; aiA: AiKind; aiB: AiKind }> = [
    { key: "v1_vs_normal", label: "v1 vs normal", aiA: "v1", aiB: "normal" },
    { key: "v2_vs_normal", label: "v2 vs normal", aiA: "v2", aiB: "normal" },
    { key: "v2_vs_v1", label: "v2 vs v1", aiA: "v2", aiB: "v1" },
  ];

  const allResults: GauntletMatchResult[] = [];
  let matchCounter = 0;

  for (const pair of aiPairs) {
    for (const mode of ["OPEN", "BLIND"] as const) {
      for (const tA of gauntletRoster) {
        for (const tB of gauntletRoster) {
          for (let g = 0; g < games; g++) {
            matchCounter++;
            const aIsP1 = g % 2 === 0;
            const res = runGauntletMatch(
              pair.key,
              pair.aiA,
              pair.aiB,
              tA,
              tB,
              mode,
              aIsP1,
              seed + matchCounter,
              level50
            );
            allResults.push(res);
          }
        }
      }
    }
  }

  const stevenResults: GauntletMatchResult[] = [];
  if (stevenMirror) {
    for (const pair of aiPairs) {
      for (const mode of ["OPEN", "BLIND"] as const) {
        for (let g = 0; g < 20; g++) {
          matchCounter++;
          const aIsP1 = g % 2 === 0;
          stevenResults.push(
            runGauntletMatch(
              pair.key,
              pair.aiA,
              pair.aiB,
              stevenTrainer,
              stevenTrainer,
              mode,
              aIsP1,
              seed + 100000 + matchCounter,
              false
            )
          );
        }
      }
    }
  }

  const lines: string[] = [];
  lines.push(
    `# Emerald E4 + Champion Round-Robin Gauntlet (${allResults.length} matches, seed=${seed}, level50=${level50})`
  );
  lines.push("");
  lines.push("## 1. Tổng kết toàn giải (25 cặp & 5 cặp gương)");
  lines.push("| Cặp AI | Mode | Phạm vi | W/L/D | Win% | Loops | Avg Turns |");
  lines.push("|---|---|---|---|---|---|---|");

  for (const pair of aiPairs) {
    for (const mode of ["OPEN", "BLIND"] as const) {
      const subAll = allResults.filter((r) => r.pairKey === pair.key && r.mode === mode);
      const subMirror = subAll.filter((r) => r.trainerA === r.trainerB);
      const sAll = summarize(subAll);
      const sMir = summarize(subMirror);
      lines.push(
        `| ${pair.label} | ${mode} | All 25 pairs | ${sAll.wins}/${sAll.losses}/${sAll.draws} | **${sAll.winPct}%** | ${sAll.loops} | ${sAll.avgTurns} |`
      );
      lines.push(
        `| ${pair.label} | ${mode} | 5 Mirrors (Ti vs Ti) | ${sMir.wins}/${sMir.losses}/${sMir.draws} | **${sMir.winPct}%** | ${sMir.loops} | ${sMir.avgTurns} |`
      );
    }
  }
  lines.push("");

  lines.push("## 2. Chi tiết theo từng nhân vật (khi AI A cầm nhân vật Ti đấu với cả 5 bên B)");
  lines.push("| Nhân vật (A) | v1 vs normal (OPEN) | v1 vs normal (BLIND) | v2 vs normal (OPEN) | v2 vs normal (BLIND) | v2 vs v1 (OPEN) | v2 vs v1 (BLIND) |");
  lines.push("|---|---|---|---|---|---|---|");
  for (const name of names) {
    const cell = (key: AiPairKey, mode: BotMode) => {
      const sub = allResults.filter((r) => r.pairKey === key && r.mode === mode && r.trainerA === name);
      const st = summarize(sub);
      return `${st.winPct}% (${st.wins}-${st.losses})`;
    };
    lines.push(
      `| **${name}** | ${cell("v1_vs_normal", "OPEN")} | ${cell("v1_vs_normal", "BLIND")} | ${cell("v2_vs_normal", "OPEN")} | ${cell("v2_vs_normal", "BLIND")} | ${cell("v2_vs_v1", "OPEN")} | ${cell("v2_vs_v1", "BLIND")} |`
    );
  }
  lines.push("");

  lines.push("## 3. Ma trận 5x5 Win% (Hàng = AI A, Cột = AI B)");
  for (const pair of aiPairs) {
    for (const mode of ["OPEN", "BLIND"] as const) {
      const sub = allResults.filter((r) => r.pairKey === pair.key && r.mode === mode);
      lines.push(...formatMatrix(`${pair.label} (${mode})`, names, sub));
    }
  }

  if (stevenMirror) {
    lines.push("## 4. Kèo gương riêng: Steven Stone (Lv gốc, 20 trận/chế độ)");
    lines.push("| Cặp AI | Mode | W/L/D | Win% | Loops | Avg Turns |");
    lines.push("|---|---|---|---|---|---|");
    for (const pair of aiPairs) {
      for (const mode of ["OPEN", "BLIND"] as const) {
        const sub = stevenResults.filter((r) => r.pairKey === pair.key && r.mode === mode);
        const st = summarize(sub);
        lines.push(
          `| ${pair.label} | ${mode} | ${st.wins}/${st.losses}/${st.draws} | **${st.winPct}%** | ${st.loops} | ${st.avgTurns} |`
        );
      }
    }
    lines.push("");
  }

  const reportText = lines.join("\n");
  const reportDir = path.resolve(process.cwd(), "reports");
  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(path.resolve(reportDir, "e4_gauntlet_report.md"), reportText, "utf-8");

  console.log(reportText);
}

main();
