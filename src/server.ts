import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { BOT_MODE } from "./config.js";
import {
  isSelfTargetMove,
  sanitizeObservation,
  sanitizePokemonState,
} from "./emeraldLookup.js";
import { MasterBattleAgent } from "./expectimaxAgent.js";
import { selectOptimalLead } from "./leadSelector.js";
import { filterObservation } from "./observationFilter.js";
import type { BattleObservation, BotAction, BotMode, PokemonState } from "./types.js";

export type TcpRequest =
  | {
      type: "GET_CONFIG";
    }
  | {
      type: "SELECT_LEAD";
      mode?: BotMode;
      botParty: PokemonState[];
      playerLead: PokemonState | null;
    }
  | {
      type: "DECIDE_ACTION";
      observation: BattleObservation;
      deterministic?: boolean;
    };

export type TcpResponse =
  | {
      type: "CONFIG";
      mode: BotMode;
      offsets: Record<string, unknown>;
    }
  | {
      ok: true;
      leadIndex?: number;
      action?: BotAction;
      targetSelf?: boolean;
      thinkTimeMs: number;
    }
  | {
      ok: false;
      error: string;
    };

function loadRamOffsetsJson(): Record<string, unknown> {
  const candidates = [
    path.resolve(process.cwd(), "data/emerald_ram_offsets.json"),
    path.resolve(import.meta.dirname ?? process.cwd(), "../data/emerald_ram_offsets.json"),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, "utf-8")) as Record<string, unknown>;
      }
    } catch {
      // try next candidate
    }
  }
  return { configured: false };
}

export function startBattleServer(
  port = 8765,
  host = "127.0.0.1"
): Promise<net.Server> {
  let agent = new MasterBattleAgent();
  let lastTurnSeen = 0;

  const server = net.createServer((socket) => {
    let buffer = "";

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let newlineIdx = buffer.indexOf("\n");

      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        newlineIdx = buffer.indexOf("\n");

        if (!line) continue;

        const t0 = performance.now();
        let response: TcpResponse;

        try {
          const req = JSON.parse(line) as TcpRequest;
          const activeBotMode: BotMode =
            process.env.BOT_MODE === "BLIND"
              ? "BLIND"
              : process.env.BOT_MODE === "OPEN"
                ? "OPEN"
                : BOT_MODE;

          if (req.type === "GET_CONFIG") {
            const offsets = loadRamOffsetsJson();
            response = { type: "CONFIG", mode: activeBotMode, offsets };
          } else if (req.type === "SELECT_LEAD") {
            agent = new MasterBattleAgent();
            lastTurnSeen = 0;
            const mode: BotMode = req.mode ?? BOT_MODE;
            const botParty = (req.botParty ?? []).map(sanitizePokemonState);
            const playerLead = req.playerLead ? sanitizePokemonState(req.playerLead) : null;
            if (botParty.length === 0) {
              response = { ok: false, error: "botParty is empty" };
            } else {
              const leadIndex = selectOptimalLead(botParty, playerLead, mode);
              const thinkTimeMs = Number((performance.now() - t0).toFixed(2));
              const partySummary = botParty.map((m, idx) => `${idx}:${m.species}(Lv${m.level})`).join(", ");
              console.log(
                `[Server] SELECT_LEAD (${mode}) vs ${playerLead?.species ?? "Hidden"} | [${partySummary}] -> slot ${leadIndex} (${botParty[leadIndex]?.species ?? "?"}) in ${thinkTimeMs}ms`
              );
              response = { ok: true, leadIndex, thinkTimeMs };
            }
          } else if (req.type === "DECIDE_ACTION") {
            const sanitized = sanitizeObservation(req.observation);
            if (sanitized.turn < lastTurnSeen) {
              agent = new MasterBattleAgent();
            }
            lastTurnSeen = sanitized.turn;

            const mode: BotMode = sanitized.mode ?? BOT_MODE;
            const cleanObs = filterObservation(sanitized, mode);
            const action = agent.decideAction(cleanObs, {
              deterministic: req.deterministic,
            });
            const thinkTimeMs = Number((performance.now() - t0).toFixed(2));
            const botName = cleanObs.botSide.active?.species ?? "?";
            const botLv = cleanObs.botSide.active?.level ?? 0;
            const botHp = cleanObs.botSide.active?.hpPercent ?? 0;
            const plActive = cleanObs.playerSide.active;
            const plName = plActive?.species ?? "?";
            const plHp = plActive?.hpPercent ?? 0;
            const plDebug =
              cleanObs.mode === "OPEN" && plActive
                ? ` Lv${plActive.level} [${(plActive.moves ?? []).map((m) => m.name).join(", ")}]`
                : "";
            const tag = cleanObs.forceSwitch ? "FORCED_SWITCH" : `Turn ${cleanObs.turn}`;
            const desc =
              action.type === "MOVE"
                ? `MOVE #${action.moveIndex} ${action.moveName}`
                : `SWITCH -> slot ${action.partyIndex} (${action.species})`;
            console.log(
              `[Server] ${tag} (${cleanObs.mode}) Bot(${botName} Lv${botLv} ${botHp}%) vs Player(${plName}${plDebug} ${plHp}%) -> ${desc} in ${thinkTimeMs}ms`
            );
            if (cleanObs.mode === "OPEN" && (cleanObs.turn === 1 || cleanObs.forceSwitch)) {
              const botPartyLog = cleanObs.botSide.party
                .map((m, idx) => `${idx}:${m.species}(Lv${m.level},${m.hpPercent}%${m.isActive ? "*" : ""})`)
                .join(", ");
              console.log(`[Server]   BotParty: [${botPartyLog}]`);
            }
            response =
              action.type === "MOVE"
                ? {
                    ok: true,
                    action,
                    targetSelf: isSelfTargetMove(action.moveName),
                    thinkTimeMs,
                  }
                : { ok: true, action, thinkTimeMs };
          } else {
            response = { ok: false, error: "Unknown request type" };
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Invalid JSON payload";
          const stack = err instanceof Error && err.stack ? `\n${err.stack.split("\n").slice(0, 3).join("\n")}` : "";
          console.error(`[Server] Request error: ${msg}${stack}`);
          response = { ok: false, error: msg };
        }

        if (!socket.destroyed) {
          socket.write(JSON.stringify(response) + "\n");
        }
      }
    });

    socket.on("error", (err) => {
      console.error(`[Server] Socket error: ${err.message}`);
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      console.log(`[Server] Emerald Battle Bot TCP listening on ${host}:${port} (BOT_MODE=${BOT_MODE})`);
      resolve(server);
    });
  });
}

const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  (process.argv[1]?.endsWith("server.ts") || process.argv[1]?.endsWith("server.js"));

if (isDirectRun) {
  startBattleServer().catch((err) => {
    console.error("[Server] Fatal startup error:", err);
    process.exit(1);
  });
}
