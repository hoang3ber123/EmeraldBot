import net from "node:net";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startBattleServer, type TcpResponse } from "../src/server.js";
import type { BattleObservation, PokemonState } from "../src/types.js";

function makeMon(
  species: string,
  level: number,
  types: string[],
  moves: string[],
  isActive = true
): PokemonState {
  return {
    species,
    level,
    hp: 100,
    maxHp: 100,
    hpPercent: 100,
    status: null,
    types,
    boosts: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    ability: "Torrent",
    item: null,
    moves: moves.map((name) => ({ name, pp: 10, maxPp: 10, disabled: false })),
    fainted: false,
    isActive,
    evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    nature: "Hardy",
  };
}

function sendTcpRequest(port: number, payload: unknown): Promise<{ res: TcpResponse; rttMs: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const client = net.createConnection({ host: "127.0.0.1", port }, () => {
      client.write(JSON.stringify(payload) + "\n");
    });

    let buf = "";
    client.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const idx = buf.indexOf("\n");
      if (idx !== -1) {
        const rttMs = Number((performance.now() - t0).toFixed(2));
        const res = JSON.parse(buf.slice(0, idx)) as TcpResponse;
        client.destroy();
        resolve({ res, rttMs });
      }
    });

    client.on("error", reject);
  });
}

describe("Phase 5: TCP Battle Server", () => {
  let server: net.Server;
  const PORT = 8765;

  beforeAll(async () => {
    server = await startBattleServer(PORT, "127.0.0.1");
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it("handles SELECT_LEAD and DECIDE_ACTION over TCP in < 75ms", async () => {
    const swampert = makeMon("Swampert", 50, ["Water", "Ground"], ["Surf", "Earthquake"], true);
    const manectric = makeMon("Manectric", 50, ["Electric"], ["Thunderbolt", "Quick Attack"], false);
    const gyarados = makeMon("Gyarados", 50, ["Water", "Flying"], ["Waterfall", "Earthquake"], true);

    const leadCall = await sendTcpRequest(PORT, {
      type: "SELECT_LEAD",
      mode: "OPEN",
      botParty: [swampert, manectric],
      playerLead: gyarados,
    });

    expect(leadCall.res.ok).toBe(true);
    if (leadCall.res.ok) {
      expect(leadCall.res.leadIndex).toBe(1);
      expect(leadCall.rttMs).toBeLessThan(75);
    }

    const obs: BattleObservation = {
      turn: 1,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: manectric,
        party: [manectric, swampert],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
      },
      playerSide: {
        active: gyarados,
        party: [gyarados],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
      },
      recentEvents: [],
    };

    const actionCall = await sendTcpRequest(PORT, {
      type: "DECIDE_ACTION",
      observation: obs,
      deterministic: true,
    });

    expect(actionCall.res.ok).toBe(true);
    if (actionCall.res.ok && actionCall.res.action) {
      expect(actionCall.res.action.type).toBe("MOVE");
      if (actionCall.res.action.type === "MOVE") {
        expect(actionCall.res.action.moveName).toBe("Thunderbolt");
      }
      expect(actionCall.rttMs).toBeLessThan(75);
      console.log(
        `[Phase 5 TCP Test] SELECT_LEAD RTT=${leadCall.rttMs}ms, DECIDE_ACTION RTT=${actionCall.rttMs}ms`
      );
    }
  });

  it("resolves numeric Species:/Move:/Ability:/Item: IDs from mGBA bridge cleanly", async () => {
    const mudkip = {
      ...makeMon("Species:283", 5, ["Water"], ["Move:33", "Move:55"], true),
      ability: "Ability:67",
      item: "Item:196",
    };
    const torchic = makeMon("Species:280", 5, ["Fire"], ["Move:10"], true);

    const leadCall = await sendTcpRequest(PORT, {
      type: "SELECT_LEAD",
      mode: "OPEN",
      botParty: [torchic, mudkip],
      playerLead: torchic,
    });

    expect(leadCall.res.ok).toBe(true);
    if (leadCall.res.ok) {
      expect(leadCall.res.leadIndex).toBe(1);
    }

    const obs: BattleObservation = {
      turn: 1,
      mode: "OPEN",
      weather: "None",
      forceSwitch: false,
      botSide: {
        active: mudkip,
        party: [mudkip],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
      },
      playerSide: {
        active: torchic,
        party: [torchic],
        spikesLayers: 0,
        reflectTurns: 0,
        lightScreenTurns: 0,
      },
      recentEvents: [],
    };

    const actionCall = await sendTcpRequest(PORT, {
      type: "DECIDE_ACTION",
      observation: obs,
      deterministic: true,
    });

    expect(actionCall.res.ok).toBe(true);
    if (actionCall.res.ok && actionCall.res.action) {
      expect(actionCall.res.action.type).toBe("MOVE");
      if (actionCall.res.action.type === "MOVE") {
        expect(actionCall.res.action.moveName).toBe("Water Gun");
        expect(actionCall.res.targetSelf).toBe(false);
      }
      expect(actionCall.rttMs).toBeLessThan(75);
    }
  });
});
