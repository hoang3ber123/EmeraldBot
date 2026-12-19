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

interface E4Trainer extends TrainerData {
  shortName: string;
}

interface AiConfig {
  label: string;
  isNormal: boolean;
  deepSearch: boolean;
  smartLead: boolean;
}

interface MatchResult {
  trainer: string;
  mode: BotMode;
  winner: "A" | "B" | "draw";
  turns: number;
  looped: boolean;
  leadA: string;
  leadB: string;
  timingsA: number[];
  divergenceLogs: string[];
}

function parseCli(): { games: number; seed: number } {
  let games = 60;
  let seed = 20261219;
  for (const arg of process.argv.slice(2)) {
    const mg = arg.match(/^--games=(\d+)$/);
    if (mg) games = Math.max(2, Number(mg[1]));
    const ms = arg.match(/^--seed=(\d+)$/);
    if (ms) seed = Number(ms[1]);
  }
  return { games, seed };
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

function toPokemonSets(trainer: TrainerData): PokemonSet[] {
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
    level: mon.level,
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

function fmtAct(a: BotAction): string {
  return a.type === "MOVE" ? `MOVE(${a.moveName})` : `SWITCH(${a.species})`;
}

function setAiFlags(cfg: AiConfig): void {
  process.env.USE_VALUE_NET = "false";
  process.env.USE_OPPONENT_MODEL = "false";
  process.env.USE_DEEP_SEARCH = cfg.deepSearch ? "true" : "false";
  process.env.USE_SMART_LEAD = cfg.smartLead ? "true" : "false";
}

function chooseLead(
  cfg: AiConfig,
  myTeam: PokemonSet[],
  oppTeam: PokemonSet[],
  mode: BotMode,
  matchSeed: number
): string {
  if (!cfg.isNormal) {
    const tb = new Battle({ formatid: "gen3customgame", seed: makeBattleSeed(matchSeed) });
    tb.setPlayer("p1", { name: "MySide", team: myTeam });
    tb.setPlayer("p2", { name: "OppSide", team: oppTeam });
    const myParty = simSideToState(tb.p1).party;
    const oppParty = mode === "OPEN" ? simSideToState(tb.p2).party : null;
    const oppLead = mode === "OPEN" ? (oppParty?.[0] ?? null) : null;
    setAiFlags(cfg);
    const idx = selectOptimalLead(myParty, oppLead, mode, "None", oppParty);
    if (idx > 0 && idx < myTeam.length) {
      const [picked] = myTeam.splice(idx, 1);
      myTeam.unshift(picked);
    }
  }
  return myTeam[0]?.species ?? "?";
}

function runMirrorMatch(
  trainer: E4Trainer,
  cfgA: AiConfig,
  cfgB: AiConfig,
  mode: BotMode,
  aIsP1: boolean,
  matchSeed: number,
  captureDivergence = false
): MatchResult {
  const teamA = toPokemonSets(trainer);
  const teamB = toPokemonSets(trainer);

  const leadA = chooseLead(cfgA, teamA, teamB, mode, matchSeed ^ 0x1111);
  const leadB = chooseLead(cfgB, teamB, teamA, mode, matchSeed ^ 0x2222);

  const p1Cfg = aIsP1 ? cfgA : cfgB;
  const p2Cfg = aIsP1 ? cfgB : cfgA;
  const p1Team = aIsP1 ? teamA : teamB;
  const p2Team = aIsP1 ? teamB : teamA;

  const battle = new Battle({ formatid: "gen3customgame", seed: makeBattleSeed(matchSeed) });
  battle.setPlayer("p1", { name: "SideP1", team: p1Team });
  battle.setPlayer("p2", { name: "SideP2", team: p2Team });

  const makeCtrl = (cfg: AiConfig, s: number) => ({
    cfg,
    agent: cfg.isNormal ? null : new MasterBattleAgent(),
    baseline: cfg.isNormal ? new BaselineEmeraldBot(createRng(s)) : null,
    revealed: new Set<string>(),
    pendingSp: null as string | null,
    pendingMove: null as string | null,
  });

  const c1 = makeCtrl(p1Cfg, matchSeed ^ 0x9e3779b9);
  const c2 = makeCtrl(p2Cfg, matchSeed ^ 0x7f4a7c15);
  const shadowV1 = captureDivergence ? new MasterBattleAgent() : null;
  const timingsA: number[] = [];
  const divergenceLogs: string[] = [];

  let guard = 0;
  while (!battle.ended && battle.turn <= MAX_TURNS && guard < 400) {
    guard++;
    const p1Req = battle.p1.activeRequest;
    const p2Req = battle.p2.activeRequest;
    const p1Active = battle.p1.active[0];
    const p2Active = battle.p2.active[0];
    if (p2Active) c1.revealed.add(p2Active.species.name);
    if (p1Active) c2.revealed.add(p1Active.species.name);

    let act1: BotAction | null = null;
    let act2: BotAction | null = null;

    const stepSide = (
      req: typeof p1Req,
      ctrl: ReturnType<typeof makeCtrl>,
      mySide: Battle["p1"],
      oppSide: Battle["p2"],
      oppActive: typeof p2Active,
      isA: boolean
    ): BotAction | null => {
      if (!req || req.wait) return null;
      const recentEvents =
        oppActive && ctrl.pendingSp === oppActive.species.name && ctrl.pendingMove
          ? [`Foe's ${ctrl.pendingSp} used ${ctrl.pendingMove}`]
          : [];
      ctrl.pendingSp = null;
      ctrl.pendingMove = null;

      const rawObs: BattleObservation = {
        turn: battle.turn,
        mode: ctrl.cfg.isNormal ? "OPEN" : mode,
        weather: mapSimWeather(battle.field.weather),
        forceSwitch: Boolean(req.forceSwitch),
        botSide: simSideToState(mySide),
        playerSide: simSideToState(oppSide),
        recentEvents,
      };
      if (ctrl.baseline) {
        return ctrl.baseline.decideAction(rawObs);
      }
      const rev: RevealedOpponentInfo = { revealedSpecies: ctrl.revealed };
      const obs = filterObservation(rawObs, mode, rev);
      setAiFlags(ctrl.cfg);
      const t0 = performance.now();
      const chosen = ctrl.agent!.decideAction(obs, { deterministic: true });
      if (isA) timingsA.push(performance.now() - t0);

      if (captureDivergence && isA && shadowV1 && !obs.forceSwitch && obs.botSide.active && obs.playerSide.active) {
        const b = obs.botSide.active;
        const p = obs.playerSide.active;
        setAiFlags({ label: "v1", isNormal: false, deepSearch: false, smartLead: false });
        const v1Act = shadowV1.decideAction(obs, { deterministic: true });
        if (fmtAct(chosen) !== fmtAct(v1Act)) {
          setAiFlags(ctrl.cfg);
          const validMoves = b.moves.map((slot, idx) => ({ slot, index: idx as 0 | 1 | 2 | 3 })).filter((x) => x.slot.pp > 0 && !x.slot.disabled);
          const validSwitches = obs.botSide.party.map((mon, idx) => ({ mon, index: idx as 0 | 1 | 2 | 3 | 4 | 5 })).filter((x) => !x.mon.fainted && !x.mon.isActive && x.mon.hpPercent > 0);
          const top5 = (ctrl.agent as unknown as {
            runBoundedExpectimax: (...args: unknown[]) => Array<{ action: BotAction; score: number }>;
          }).runBoundedExpectimax(obs, b, p, validMoves, validSwitches, performance.now(), 62).slice(0, 5);
          const depth = ctrl.agent!.getLastDepthReached();
          divergenceLogs.push(
            `  [Turn ${battle.turn}] ${b.species}(${b.hpPercent}%, ${b.status}) vs ${p.species}(${p.hpPercent}%, ${p.status}) | depth=${depth} | v2=${fmtAct(chosen)} vs v1=${fmtAct(v1Act)}\n` +
            `    v2 Top5: ${top5.map((x) => `${fmtAct(x.action)}:${x.score.toFixed(1)}`).join(" | ")}`
          );
        }
      }
      return chosen;
    };

    act1 = stepSide(p1Req, c1, battle.p1, battle.p2, p2Active, aIsP1);
    act2 = stepSide(p2Req, c2, battle.p2, battle.p1, p1Active, !aIsP1);

    if (act1) {
      if (act1.type === "MOVE" && p1Active) {
        c2.pendingSp = p1Active.species.name;
        c2.pendingMove = act1.moveName;
      }
      if (!battle.choose("p1", actionToSimChoice(act1))) battle.choose("p1", "default");
    }
    if (act2) {
      if (act2.type === "MOVE" && p2Active) {
        c1.pendingSp = p2Active.species.name;
        c1.pendingMove = act2.moveName;
      }
      if (!battle.choose("p2", actionToSimChoice(act2))) battle.choose("p2", "default");
    }
  }

  const looped = !battle.ended && battle.turn >= MAX_TURNS;
  let winner: "A" | "B" | "draw" = "draw";
  if (battle.winner === "SideP1") winner = aIsP1 ? "A" : "B";
  else if (battle.winner === "SideP2") winner = aIsP1 ? "B" : "A";

  return {
    trainer: trainer.shortName,
    mode,
    winner,
    turns: battle.turn,
    looped,
    leadA,
    leadB,
    timingsA,
    divergenceLogs,
  };
}

function summarize(rows: MatchResult[]) {
  const wins = rows.filter((r) => r.winner === "A").length;
  const losses = rows.filter((r) => r.winner === "B").length;
  const draws = rows.filter((r) => r.winner === "draw").length;
  const loops = rows.filter((r) => r.looped).length;
  const decisive = wins + losses;
  const winPct = decisive > 0 ? ((wins / decisive) * 100).toFixed(1) : "0.0";
  const avgTurns = rows.length > 0 ? (rows.reduce((s, r) => s + r.turns, 0) / rows.length).toFixed(1) : "0.0";
  const times = rows.flatMap((r) => r.timingsA).sort((a, b) => a - b);
  const avgMs = times.length > 0 ? (times.reduce((s, t) => s + t, 0) / times.length).toFixed(2) : "0.00";
  const p99Ms = times.length > 0 ? times[Math.min(times.length - 1, Math.floor(times.length * 0.99))].toFixed(2) : "0.00";
  const maxMs = times.length > 0 ? times[times.length - 1].toFixed(2) : "0.00";
  return { wins, losses, draws, loops, winPct, avgTurns, avgMs, p99Ms, maxMs };
}

function main(): void {
  const { games, seed } = parseCli();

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

  const roster: E4Trainer[] = [
    ...e4Raw,
    { ...wallaceRaw, shortName: "Wallace" },
    { ...stevenRaw, shortName: "Steven" },
  ];

  const cfgNormal: AiConfig = { label: "normal", isNormal: true, deepSearch: false, smartLead: false };
  const cfgV1: AiConfig = { label: "v1", isNormal: false, deepSearch: false, smartLead: false };
  const cfgV2: AiConfig = { label: "v2", isNormal: false, deepSearch: true, smartLead: true };
  const cfgSmartLeadOnly: AiConfig = { label: "SMART_LEAD_only", isNormal: false, deepSearch: false, smartLead: true };
  const cfgDeepOnly: AiConfig = { label: "DEEP_SEARCH_only", isNormal: false, deepSearch: true, smartLead: false };

  const out: string[] = [];
  out.push(`# Audit v2-mirror Report (games=${games}/mode, seed=${seed})`);
  out.push("");

  // 1. 6 Mirror Matchups: v2 vs v1 (60 OPEN + 60 BLIND each = 720 matches)
  const v2VsV1Rows: MatchResult[] = [];
  let mc = 0;
  for (const tr of roster) {
    for (const mode of ["OPEN", "BLIND"] as const) {
      for (let g = 0; g < games; g++) {
        mc++;
        v2VsV1Rows.push(runMirrorMatch(tr, cfgV2, cfgV1, mode, g % 2 === 0, seed + mc, false));
      }
    }
  }

  out.push(`## 1. 6 Kèo Gương v2 vs v1 (n=${games}/chế độ, tổng ${v2VsV1Rows.length} trận)`);
  out.push("| Trainer | OPEN W/L/D | OPEN Win% | BLIND W/L/D | BLIND Win% | Gộp Win% | Loops | Avg Turns | Latency (avg/p99/max) |");
  out.push("|---|---|---|---|---|---|---|---|---|");
  for (const tr of roster) {
    const o = summarize(v2VsV1Rows.filter((r) => r.trainer === tr.shortName && r.mode === "OPEN"));
    const b = summarize(v2VsV1Rows.filter((r) => r.trainer === tr.shortName && r.mode === "BLIND"));
    const all = summarize(v2VsV1Rows.filter((r) => r.trainer === tr.shortName));
    out.push(
      `| **${tr.shortName}** | ${o.wins}/${o.losses}/${o.draws} | **${o.winPct}%** | ${b.wins}/${b.losses}/${b.draws} | **${b.winPct}%** | **${all.winPct}%** | ${all.loops} | ${all.avgTurns} | ${all.avgMs}/${all.p99Ms}/${all.maxMs}ms |`
    );
  }
  const totAll = summarize(v2VsV1Rows);
  const totOpen = summarize(v2VsV1Rows.filter((r) => r.mode === "OPEN"));
  const totBlind = summarize(v2VsV1Rows.filter((r) => r.mode === "BLIND"));
  out.push(
    `| **TOTAL** | ${totOpen.wins}/${totOpen.losses}/${totOpen.draws} | **${totOpen.winPct}%** | ${totBlind.wins}/${totBlind.losses}/${totBlind.draws} | **${totBlind.winPct}%** | **${totAll.winPct}%** | ${totAll.loops} | ${totAll.avgTurns} | ${totAll.avgMs}/${totAll.p99Ms}/${totAll.maxMs}ms |`
  );
  out.push("");

  // Lead table
  out.push("## 2. Lead được chọn (v1 vs v2)");
  out.push("| Trainer | OPEN (v1 Lead) | OPEN (v2 Lead) | BLIND (v1 Lead) | BLIND (v2 Lead) |");
  out.push("|---|---|---|---|---|");
  for (const tr of roster) {
    const oRow = v2VsV1Rows.find((r) => r.trainer === tr.shortName && r.mode === "OPEN")!;
    const bRow = v2VsV1Rows.find((r) => r.trainer === tr.shortName && r.mode === "BLIND")!;
    out.push(`| **${tr.shortName}** | ${oRow.leadB} | ${oRow.leadA} | ${bRow.leadB} | ${bRow.leadA} |`);
  }
  out.push("");

  // 2. Sidney vs normal (v1 vs normal & v2 vs normal, 60 OPEN + 60 BLIND each = 240 matches)
  const sidney = roster.find((t) => t.shortName === "Sidney")!;
  const sidneyV1Norm: MatchResult[] = [];
  const sidneyV2Norm: MatchResult[] = [];
  for (const mode of ["OPEN", "BLIND"] as const) {
    for (let g = 0; g < games; g++) {
      mc++;
      sidneyV1Norm.push(runMirrorMatch(sidney, cfgV1, cfgNormal, mode, g % 2 === 0, seed + 50000 + mc, false));
      sidneyV2Norm.push(runMirrorMatch(sidney, cfgV2, cfgNormal, mode, g % 2 === 0, seed + 60000 + mc, false));
    }
  }
  out.push(`## 3. Đối chiếu Sidney vs normal (n=${games}/chế độ, tổng 240 trận)`);
  out.push("| Cặp AI | Mode | W/L/D | Win% | Loops | Avg Turns |");
  out.push("|---|---|---|---|---|---|");
  for (const [label, arr] of [["v1 vs normal", sidneyV1Norm], ["v2 vs normal", sidneyV2Norm]] as const) {
    for (const mode of ["OPEN", "BLIND"] as const) {
      const st = summarize(arr.filter((r) => r.mode === mode));
      out.push(`| ${label} | ${mode} | ${st.wins}/${st.losses}/${st.draws} | **${st.winPct}%** | ${st.loops} | ${st.avgTurns} |`);
    }
  }
  out.push("");

  // 3. Ablation on Sidney BLIND & Glacia BLIND (60 matches each vs v1)
  const glacia = roster.find((t) => t.shortName === "Glacia")!;
  out.push(`## 4. Tách biến trên Sidney BLIND & Glacia BLIND (n=${games}/cấu hình vs v1)`);
  out.push("| Trainer | SMART_LEAD only | DEEP_SEARCH only | v2 (A+B) |");
  out.push("|---|---|---|---|");
  for (const tr of [sidney, glacia]) {
    const slRows: MatchResult[] = [];
    const dsRows: MatchResult[] = [];
    for (let g = 0; g < games; g++) {
      mc++;
      slRows.push(runMirrorMatch(tr, cfgSmartLeadOnly, cfgV1, "BLIND", g % 2 === 0, seed + 70000 + mc, false));
      dsRows.push(runMirrorMatch(tr, cfgDeepOnly, cfgV1, "BLIND", g % 2 === 0, seed + 80000 + mc, false));
    }
    const sl = summarize(slRows);
    const ds = summarize(dsRows);
    const v2 = summarize(v2VsV1Rows.filter((r) => r.trainer === tr.shortName && r.mode === "BLIND"));
    out.push(
      `| **${tr.shortName} (BLIND)** | ${sl.winPct}% (${sl.wins}-${sl.losses}) | ${ds.winPct}% (${ds.wins}-${ds.losses}) | ${v2.winPct}% (${v2.wins}-${v2.losses}) |`
    );
  }
  out.push("");

  // 4. Sample divergence logs
  out.push("## 5. Log mổ lượt thực tế (v2 thua v1 ở Sidney/Glacia BLIND & v2 thắng v1 ở Drake/Steven OPEN)");
  const printSamples = (tr: E4Trainer, mode: BotMode, wantWinner: "A" | "B", limit: number) => {
    out.push(`### ${tr.shortName} (${mode}) — ${wantWinner === "B" ? "v2 THUA v1" : "v2 THẮNG v1"}`);
    let found = 0;
    for (let g = 0; g < games && found < limit; g++) {
      const mIdx = roster.indexOf(tr) * 2 * games + (mode === "OPEN" ? 0 : games) + g + 1;
      const res = runMirrorMatch(tr, cfgV2, cfgV1, mode, g % 2 === 0, seed + mIdx, true);
      if (res.winner === wantWinner && res.divergenceLogs.length > 0) {
        found++;
        out.push(`**Match #${g + 1}** (turns=${res.turns}, v2 Lead=${res.leadA} vs v1 Lead=${res.leadB}):`);
        out.push(...res.divergenceLogs.slice(0, 6));
        out.push("");
      }
    }
  };

  printSamples(sidney, "BLIND", "B", 3);
  printSamples(glacia, "BLIND", "B", 3);
  const drake = roster.find((t) => t.shortName === "Drake")!;
  const steven = roster.find((t) => t.shortName === "Steven")!;
  printSamples(drake, "OPEN", "A", 1);
  printSamples(steven, "OPEN", "A", 1);

  const report = out.join("\n");
  fs.mkdirSync(path.resolve(process.cwd(), "reports"), { recursive: true });
  fs.writeFileSync(path.resolve(process.cwd(), "reports/v2_mirror_audit.md"), report, "utf-8");
  console.log(report);
}

main();
