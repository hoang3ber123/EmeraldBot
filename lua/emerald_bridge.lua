-- mGBA Lua Bridge for Pokemon Emerald (US - BPEE)
-- Uses strictly mGBA Lua API: emu:read8/16/32, emu:write8/16/32, callbacks:add("frame", ...), socket.tcp()

local HOST = "127.0.0.1"
local PORT = 8765
local BOT_MODE = "OPEN" -- "OPEN" or "BLIND"
local ROM_PROFILE = "retail" -- auto-detected: "retail" or "modern"
local lastSourceInfo = "unavailable"

local function hasBulbasaurStatsAt(speciesInfoAddr)
  if not emu or not emu.read8 then return false end
  local base = speciesInfoAddr + 28 -- gSpeciesInfo[1] (Bulbasaur)
  local ok, b0, b1, b2, b3, b4, b5 = pcall(function()
    return emu:read8(base), emu:read8(base + 1), emu:read8(base + 2),
           emu:read8(base + 3), emu:read8(base + 4), emu:read8(base + 5)
  end)
  if not ok then return false end
  return b0 == 45 and b1 == 49 and b2 == 49 and b3 == 45 and b4 == 65 and b5 == 65
end

local function detectRomProfile()
  if not emu or not emu.read32 then return "retail" end
  local okCode, gameCode = pcall(function() return emu:read32(0x080000AC) end)
  local isBpee = okCode and gameCode == 0x45455042 -- "BPEE" little-endian

  if hasBulbasaurStatsAt(0x083203CC) then
    return "retail"
  elseif hasBulbasaurStatsAt(0x0878D0D8) then
    return "modern"
  end

  if not isBpee then
    console:log(string.format("[EmeraldBot] WARNING: ROM gameCode=0x%X is not BPEE; falling back to retail profile.", okCode and gameCode or 0))
  else
    console:log("[EmeraldBot] WARNING: Unknown BPEE ROM variant (neither retail nor modern gSpeciesInfo match); falling back to retail profile.")
  end
  return "retail"
end

local function getScriptDir()
  if type(debug) ~= "table" or type(debug.getinfo) ~= "function" then
    lastSourceInfo = "debug.getinfo unavailable"
    return nil
  end
  local ok, info = pcall(debug.getinfo, 1, "S")
  if not ok or not info or not info.source then
    lastSourceInfo = "debug.getinfo returned nil"
    return nil
  end
  local src = tostring(info.source)
  lastSourceInfo = src
  if src:sub(1, 1) == "@" then
    src = src:sub(2)
  end
  src = src:gsub("\\", "/")
  local dir = src:match("^(.*)/[^/]+$")
  return dir
end

local function getOffsetsCandidates(profile)
  local candidates = {}
  local suffix = (profile == "modern") and "emerald_ram_offsets.modern.json" or "emerald_ram_offsets.retail.json"
  if type(_G.EMERALD_BOT_ROOT) == "string" and _G.EMERALD_BOT_ROOT ~= "" then
    local root = _G.EMERALD_BOT_ROOT:gsub("\\", "/"):gsub("/+$", "")
    table.insert(candidates, root .. "/data/" .. suffix)
    if profile == "retail" then
      table.insert(candidates, root .. "/data/emerald_ram_offsets.json")
    end
  end
  local dir = getScriptDir()
  if dir and dir ~= "" then
    table.insert(candidates, dir .. "/../data/" .. suffix)
    table.insert(candidates, dir .. "/data/" .. suffix)
    if profile == "retail" then
      table.insert(candidates, dir .. "/../data/emerald_ram_offsets.json")
      table.insert(candidates, dir .. "/data/emerald_ram_offsets.json")
    end
  end
  table.insert(candidates, "data/" .. suffix)
  table.insert(candidates, "../data/" .. suffix)
  if profile == "retail" then
    table.insert(candidates, "data/emerald_ram_offsets.json")
    table.insert(candidates, "../data/emerald_ram_offsets.json")
  end
  return candidates
end

local RAM = {
  configured = false,
  gEnemyParty = nil,
  gPlayerParty = nil,
  gSaveBlock2Ptr = nil,
  gBattleMons = nil,
  gBattleWeather = nil,
  gSideTimers = nil,
  gBattleTypeFlags = nil,
  gBattleOutcome = nil,
  gChosenActionByBattler = nil,
  gBattleResources = nil,
  gBattleStruct = nil,
  AI_THINKING_STRUCT = nil,
  gBattleMainFunc = nil,
  gBattleCommunication = nil,
  gBattlerPartyIndexes = nil,
  gChosenMoveByBattler = nil,
  gBattleResults = nil,
  gSpeciesInfo = nil,
  HandleTurnActionSelectionState = nil,
}

-- Verified pokeemerald constants & struct offsets
local BATTLE_TYPE_DOUBLE = 0x0001
local BATTLE_TYPE_TRAINER = 0x0008
local BATTLE_TYPE_TWO_OPPONENTS = 0x8000
local BATTLE_STYLE_SET = 1
local PARTY_SIZE = 6
local PARTY_MON_SIZE = 100
local BATTLE_MON_SIZE = 0x58 -- 88 bytes

local BS_OFF_MOVE_TARGET = 12
local BS_OFF_BATTLER_PARTY_INDEXES = 88
local BS_OFF_MON_TO_SWITCH_INTO_ID = 92
local BS_OFF_CHOSEN_MOVE_POSITIONS = 128
local BS_OFF_AI_MON_TO_SWITCH_INTO_ID = 660

local SIDE_TIMER_SIZE = 11
local SPECIES_INFO_SIZE = 28

local STATUS2_MULTIPLETURNS = 0x1000
local STATUS2_RECHARGE = 0x400000

local STATE_WAIT_ACTION_CONFIRMED_STANDBY = 5
local STATE_WAIT_ACTION_CONFIRMED = 6

local B_ACTION_USE_MOVE = 0
local B_ACTION_SWITCH = 2

local TYPE_NAMES = {
  [0] = "Normal", [1] = "Fighting", [2] = "Flying", [3] = "Poison",
  [4] = "Ground", [5] = "Rock", [6] = "Bug", [7] = "Ghost",
  [8] = "Steel", [9] = "Normal", [10] = "Fire", [11] = "Water",
  [12] = "Grass", [13] = "Electric", [14] = "Psychic", [15] = "Ice",
  [16] = "Dragon", [17] = "Dark",
}

local NATURES = {
  "Hardy", "Lonely", "Brave", "Adamant", "Naughty",
  "Bold", "Docile", "Relaxed", "Impish", "Lax",
  "Timid", "Hasty", "Serious", "Jolly", "Naive",
  "Modest", "Mild", "Quiet", "Bashful", "Rash",
  "Calm", "Gentle", "Sassy", "Careful", "Quirky",
}

-- Substruct position map for each (personality % 24): {posOfType0, posOfType1, posOfType2, posOfType3}
local SUBSTRUCT_ORDERS = {
  [0]  = {0,1,2,3}, [1]  = {0,1,3,2}, [2]  = {0,2,1,3}, [3]  = {0,3,1,2},
  [4]  = {0,2,3,1}, [5]  = {0,3,2,1}, [6]  = {1,0,2,3}, [7]  = {1,0,3,2},
  [8]  = {2,0,1,3}, [9]  = {3,0,1,2}, [10] = {2,0,3,1}, [11] = {3,0,2,1},
  [12] = {1,2,0,3}, [13] = {1,3,0,2}, [14] = {2,1,0,3}, [15] = {3,1,0,2},
  [16] = {2,3,0,1}, [17] = {3,2,0,1}, [18] = {1,2,3,0}, [19] = {1,3,2,0},
  [20] = {2,1,3,0}, [21] = {3,1,2,0}, [22] = {2,3,1,0}, [23] = {3,2,1,0},
}

local sock = nil
local recvBuffer = ""
local inTrainerBattlePrev = false
local unsupportedBattleLogged = false
local leadSelectedForBattle = false
local leadIntroGuardActive = false
local actionRequestedForTurn = false
local forcedSwitchSentForFaint = false
local battleActiveMonSeenAlive = false
local turnCounter = 0
local frameCount = 0
local pendingRequestType = nil
local pendingFrames = 0
local pendingBotRamSlots = nil
local configSyncedFromServer = false
local lastConfigAttemptFrame = -120

local function applyOffsetsFromJson(content, sourceLabel)
  if content:match('"configured"%s*:%s*true') then
    RAM.configured = true
  else
    RAM.configured = false
    console:log("[EmeraldBot] RAM offsets not configured (configured=false). Vanilla AI active.")
    return false
  end

  local OFFSET_KEYS = {
    "gEnemyParty",
    "gPlayerParty",
    "gSaveBlock2Ptr",
    "gBattleMons",
    "gBattleWeather",
    "gSideTimers",
    "gBattleTypeFlags",
    "gBattleOutcome",
    "gChosenActionByBattler",
    "gBattleResources",
    "gBattleStruct",
    "AI_THINKING_STRUCT",
    "gBattleMainFunc",
    "gBattleCommunication",
    "gBattlerPartyIndexes",
    "gChosenMoveByBattler",
    "gBattleResults",
    "gSpeciesInfo",
    "HandleTurnActionSelectionState",
  }

  local loaded = 0
  for _, key in ipairs(OFFSET_KEYS) do
    local hex = content:match('"' .. key .. '"%s*:%s*"0x([0-9a-fA-F]+)"')
    if hex then
      RAM[key] = tonumber(hex, 16)
      loaded = loaded + 1
    end
  end

  local missing = {}
  for _, reqKey in ipairs({
    "gEnemyParty", "gPlayerParty", "gBattleMons", "gBattleStruct",
    "gChosenActionByBattler", "gBattleMainFunc", "gBattleCommunication",
    "gBattlerPartyIndexes", "gChosenMoveByBattler", "HandleTurnActionSelectionState",
  }) do
    if not RAM[reqKey] then
      table.insert(missing, reqKey)
    end
  end
  if #missing > 0 then
    console:log("[EmeraldBot] WARNING: Missing offsets (re-run npm run parse:symbols): " .. table.concat(missing, ", "))
  else
    console:log(string.format("[EmeraldBot] Offsets loaded (%d symbols, profile=%s) from %s. Mode=%s", loaded, ROM_PROFILE, sourceLabel, BOT_MODE))
  end
  return true
end

local function loadOffsets()
  ROM_PROFILE = detectRomProfile()
  local candidates = getOffsetsCandidates(ROM_PROFILE)
  local loadedPath = nil
  local content = nil

  for _, candidate in ipairs(candidates) do
    local f = io.open(candidate, "r")
    if f then
      content = f:read("*a")
      f:close()
      loadedPath = candidate
      break
    end
  end

  if not loadedPath or not content then
    console:log(
      "[EmeraldBot] Local emerald_ram_offsets.json not found (info.source="
        .. tostring(lastSourceInfo)
        .. "; tried: "
        .. table.concat(candidates, ", ")
        .. "). Will attempt GET_CONFIG from server 127.0.0.1:" .. tostring(PORT) .. "."
    )
    return
  end

  applyOffsetsFromJson(content, loadedPath)
end

local function closeSocket()
  if sock then
    if sock.close then pcall(function() sock:close() end) end
    sock = nil
  end
  recvBuffer = ""
end

local function ensureConnected()
  if sock then return true end
  if not socket or not socket.tcp then return false end

  local client = socket.tcp()
  if not client then return false end
  if client.settimeout then
    client:settimeout(0.05)
  end
  local ok, err = client:connect(HOST, PORT)
  if not ok then
    if client.close then pcall(function() client:close() end) end
    return false
  end
  sock = client
  recvBuffer = ""
  console:log("[EmeraldBot] Connected to Battle Bot Server at " .. HOST .. ":" .. PORT)
  return true
end

local function sendJsonAsync(payload)
  if not ensureConnected() then return false end
  local ok, err = sock:send(payload .. "\n")
  if not ok then
    -- Retry once on stale socket
    closeSocket()
    if not ensureConnected() then return false end
    ok, err = sock:send(payload .. "\n")
    if not ok then
      closeSocket()
      return false
    end
  end
  return true
end

local function pollJsonResponse()
  if not sock then return nil end
  local chunk, err = sock:receive(4096)
  if chunk and #chunk > 0 then
    recvBuffer = recvBuffer .. chunk
    local nl = recvBuffer:find("\n", 1, true)
    if nl then
      local line = recvBuffer:sub(1, nl - 1)
      recvBuffer = recvBuffer:sub(nl + 1)
      return line
    end
    return nil
  end
  if err and err ~= "would block" and (not socket.ERRORS or err ~= socket.ERRORS.AGAIN) then
    console:log("[EmeraldBot] Socket error during receive: " .. tostring(err))
    closeSocket()
  end
  return nil
end

local function waitForJsonResponse(timeoutMs)
  if not sock then return nil, 0 end
  local hasClock = (type(os) == "table" and type(os.clock) == "function")
  local t0 = hasClock and os.clock() or 0
  local timeoutSec = (timeoutMs or 50) / 1000.0
  local iters = 0
  while sock do
    local line = pollJsonResponse()
    if line then
      local elapsedMs = hasClock and ((os.clock() - t0) * 1000.0) or 0
      return line, elapsedMs
    end
    iters = iters + 1
    if hasClock then
      if (os.clock() - t0) >= timeoutSec then break end
    elseif iters >= 50000 then
      break
    end
    if sock and type(sock.hasdata) == "function" then
      pcall(function() sock:hasdata() end)
    end
  end
  local elapsedMs = hasClock and ((os.clock() - t0) * 1000.0) or 0
  return nil, elapsedMs
end

local function readBattlerPartyIndex(battlerIdx)
  if not RAM.gBattlerPartyIndexes then return 0 end
  return emu:read16(RAM.gBattlerPartyIndexes + (battlerIdx * 2))
end

local function writeBattlerPartyIndex(battlerIdx, slotIdx)
  if not RAM.gBattlerPartyIndexes then return end
  emu:write16(RAM.gBattlerPartyIndexes + (battlerIdx * 2), slotIdx)
end

local function isInTrainerBattle()
  if not RAM.gBattleTypeFlags or not RAM.gBattleOutcome then return false end
  local flags = emu:read32(RAM.gBattleTypeFlags)
  local outcome = emu:read8(RAM.gBattleOutcome)
  if (flags & BATTLE_TYPE_TRAINER) == 0 or outcome ~= 0 then
    unsupportedBattleLogged = false
    return false
  end
  if (flags & (BATTLE_TYPE_DOUBLE | BATTLE_TYPE_TWO_OPPONENTS)) ~= 0 then
    if not unsupportedBattleLogged then
      unsupportedBattleLogged = true
      console:log(string.format(
        "[EmeraldBot] Unsupported Double / Two-Opponents battle (flags=0x%X); skipping bot and using vanilla AI.",
        flags
      ))
    end
    return false
  end
  return true
end

local function isInTurnActionSelection()
  if not RAM.gBattleMainFunc or not RAM.HandleTurnActionSelectionState then return false end
  local fn = emu:read32(RAM.gBattleMainFunc)
  return (fn & ~1) == (RAM.HandleTurnActionSelectionState & ~1)
end

-- SaveBlock2 + 0x15 bit 1 = optionsBattleStyle (0=SHIFT, 1=SET)
local function enforceSetMode()
  if not RAM.gSaveBlock2Ptr then return end
  local sb2 = emu:read32(RAM.gSaveBlock2Ptr)
  if sb2 == 0 then return end
  local optHi = emu:read8(sb2 + 0x15)
  if (optHi & 0x02) == 0 then
    emu:write8(sb2 + 0x15, optHi | 0x02)
  end
end

local function decodeStatus(statusVal)
  if not statusVal or statusVal == 0 then return "null" end
  if (statusVal & 0x80) ~= 0 then return '"tox"' end
  if (statusVal & 0x40) ~= 0 then return '"par"' end
  if (statusVal & 0x20) ~= 0 then return '"frz"' end
  if (statusVal & 0x10) ~= 0 then return '"brn"' end
  if (statusVal & 0x08) ~= 0 then return '"psn"' end
  if (statusVal & 0x07) ~= 0 then return '"slp"' end
  return "null"
end

local function readWeatherName()
  if not RAM.gBattleWeather then return "None" end
  local w = emu:read16(RAM.gBattleWeather)
  if (w & 0x07) ~= 0 then return "Rain" end
  if (w & 0x18) ~= 0 then return "Sand" end
  if (w & 0x60) ~= 0 then return "Sun" end
  if (w & 0x80) ~= 0 then return "Hail" end
  return "None"
end

local function readSideTimers(sideIdx)
  if not RAM.gSideTimers then return 0, 0, 0 end
  local addr = RAM.gSideTimers + (sideIdx * SIDE_TIMER_SIZE)
  local reflect = emu:read8(addr + 0)
  local lightScreen = emu:read8(addr + 2)
  local spikes = emu:read8(addr + 10)
  return spikes, reflect, lightScreen
end

local function readSpeciesAbility(speciesId, abilityNum)
  if not RAM.gSpeciesInfo or speciesId <= 0 or speciesId > 411 then return 0 end
  local base = RAM.gSpeciesInfo + (speciesId * SPECIES_INFO_SIZE)
  local ab0 = emu:read8(base + 22)
  local ab1 = emu:read8(base + 23)
  if abilityNum == 1 and ab1 ~= 0 then return ab1 end
  return ab0
end

local function calcSecureChecksum(words)
  local sum = 0
  for i = 0, 11 do
    local w = words[i]
    sum = (sum + (w & 0xFFFF) + ((w >> 16) & 0xFFFF)) & 0xFFFF
  end
  return sum
end

-- Decrypt struct Pokemon (100 bytes) at addr
local function decryptPartyMon(addr, slotIdx, sideLabel)
  local side = sideLabel or "?"
  local personality = emu:read32(addr + 0x00)
  local otId = emu:read32(addr + 0x04)
  local level = emu:read8(addr + 0x54)
  local hp = emu:read16(addr + 0x56)
  local maxHp = emu:read16(addr + 0x58)
  local csum = emu:read16(addr + 0x1C)
  local order = SUBSTRUCT_ORDERS[personality % 24]
  local s0 = order[1] * 3
  local s1 = order[2] * 3
  local s2 = order[3] * 3
  local s3 = order[4] * 3

  if maxHp == 0 or level == 0 then
    if personality ~= 0 and slotIdx ~= nil then
      local key = (personality ~ otId) & 0xFFFFFFFF
      local g0 = (emu:read32(addr + 0x20 + (s0 * 4)) ~ key) & 0xFFFFFFFF
      local flags = RAM.gBattleTypeFlags and emu:read32(RAM.gBattleTypeFlags) or 0
      console:log(string.format(
        "[EmeraldBot][DIAG NIL_MON] side=%s slot=%d pers=0x%08X otId=0x%08X csum=0x%04X g0=0x%08X flags=0x%X lv=%d hp=%d maxHp=%d reason=zero_level_or_maxHp",
        side, slotIdx, personality, otId, csum, g0, flags, level, hp, maxHp
      ))
    end
    return nil
  end

  local key = (personality ~ otId) & 0xFFFFFFFF
  local rawWords = {}
  local xorWords = {}
  for i = 0, 11 do
    local raw = emu:read32(addr + 0x20 + (i * 4))
    rawWords[i] = raw
    xorWords[i] = (raw ~ key) & 0xFFFFFFFF
  end

  local xorSum = calcSecureChecksum(xorWords)
  local words = xorWords
  if xorSum ~= csum then
    local plainSum = calcSecureChecksum(rawWords)
    if plainSum == csum then
      words = rawWords
    else
      if personality ~= 0 and slotIdx ~= nil then
        local flags = RAM.gBattleTypeFlags and emu:read32(RAM.gBattleTypeFlags) or 0
        console:log(string.format(
          "[EmeraldBot][DIAG NIL_MON] side=%s slot=%d pers=0x%08X otId=0x%08X csum=0x%04X xorSum=0x%04X plainSum=0x%04X g0=0x%08X flags=0x%X lv=%d hp=%d maxHp=%d reason=checksum_mismatch",
          side, slotIdx, personality, otId, csum, xorSum, plainSum, xorWords[s0], flags, level, hp, maxHp
        ))
      end
      return nil
    end
  end

  local speciesId = words[s0] & 0xFFFF
  if speciesId == 0 or speciesId > 411 then
    if personality ~= 0 and slotIdx ~= nil then
      local flags = RAM.gBattleTypeFlags and emu:read32(RAM.gBattleTypeFlags) or 0
      console:log(string.format(
        "[EmeraldBot][DIAG NIL_MON] side=%s slot=%d pers=0x%08X otId=0x%08X csum=0x%04X g0=0x%08X flags=0x%X speciesId=%d lv=%d hp=%d maxHp=%d reason=invalid_species",
        side, slotIdx, personality, otId, csum, words[s0], flags, speciesId, level, hp, maxHp
      ))
    end
    return nil
  end
  local itemId = (words[s0] >> 16) & 0xFFFF

  local moves = {
    words[s1] & 0xFFFF,
    (words[s1] >> 16) & 0xFFFF,
    words[s1 + 1] & 0xFFFF,
    (words[s1 + 1] >> 16) & 0xFFFF,
  }
  local pps = {
    words[s1 + 2] & 0xFF,
    (words[s1 + 2] >> 8) & 0xFF,
    (words[s1 + 2] >> 16) & 0xFF,
    (words[s1 + 2] >> 24) & 0xFF,
  }

  local ev0 = words[s2]
  local ev1 = words[s2 + 1]
  local hpEv = ev0 & 0xFF
  local atkEv = (ev0 >> 8) & 0xFF
  local defEv = (ev0 >> 16) & 0xFF
  local speEv = (ev0 >> 24) & 0xFF
  local spaEv = ev1 & 0xFF
  local spdEv = (ev1 >> 8) & 0xFF

  local ivWord = words[s3 + 1]
  local hpIv = ivWord & 0x1F
  local atkIv = (ivWord >> 5) & 0x1F
  local defIv = (ivWord >> 10) & 0x1F
  local speIv = (ivWord >> 15) & 0x1F
  local spaIv = (ivWord >> 20) & 0x1F
  local spdIv = (ivWord >> 25) & 0x1F
  local abilityNum = (ivWord >> 31) & 1

  local abilityId = readSpeciesAbility(speciesId, abilityNum)
  local status = emu:read32(addr + 0x50)
  local nature = NATURES[(personality % 25) + 1] or "Hardy"

  local t0 = RAM.gSpeciesInfo and emu:read8(RAM.gSpeciesInfo + speciesId * SPECIES_INFO_SIZE + 6) or 0
  local t1 = RAM.gSpeciesInfo and emu:read8(RAM.gSpeciesInfo + speciesId * SPECIES_INFO_SIZE + 7) or t0

  return {
    speciesId = speciesId,
    itemId = itemId,
    abilityId = abilityId,
    level = level,
    hp = hp,
    maxHp = maxHp,
    hpPercent = math.floor((hp * 100) / maxHp),
    status = status,
    moves = moves,
    pps = pps,
    evs = { hp = hpEv, atk = atkEv, def = defEv, spa = spaEv, spd = spdEv, spe = speEv },
    ivs = { hp = hpIv, atk = atkIv, def = defIv, spa = spaIv, spd = spdIv, spe = speIv },
    ivWord = ivWord,
    personality = personality,
    otId = otId,
    nature = nature,
    atk = emu:read16(addr + 0x5A),
    def = emu:read16(addr + 0x5C),
    spe = emu:read16(addr + 0x5E),
    spa = emu:read16(addr + 0x60),
    spd = emu:read16(addr + 0x62),
    types = { t0, t1 },
  }
end

local function formatTypesJson(t0, t1)
  local n0 = TYPE_NAMES[t0] or "Normal"
  if t1 ~= nil and t1 ~= t0 and TYPE_NAMES[t1] then
    return string.format('["%s","%s"]', n0, TYPE_NAMES[t1])
  end
  return string.format('["%s"]', n0)
end

local function monDataToJson(m, isActive, hidePrivate)
  local movesJson = "null"
  if not hidePrivate then
    local moveParts = {}
    for i = 1, 4 do
      local moveId = m.moves[i] or 0
      local pp = m.pps[i] or 0
      if moveId > 0 then
        table.insert(moveParts, string.format(
          '{"name":"Move:%d","pp":%d,"maxPp":%d,"disabled":false}',
          moveId, pp, math.max(pp, 10)
        ))
      end
    end
    movesJson = "[" .. table.concat(moveParts, ",") .. "]"
  end

  local abilityJson = "null"
  if (not hidePrivate) and m.abilityId and m.abilityId > 0 then
    abilityJson = string.format('"Ability:%d"', m.abilityId)
  end

  local itemJson = "null"
  if (not hidePrivate) and m.itemId and m.itemId > 0 then
    itemJson = string.format('"Item:%d"', m.itemId)
  end

  local boosts = m.boosts or { atk = 0, def = 0, spa = 0, spd = 0, spe = 0 }

  return string.format(
    '{"species":"Species:%d","level":%d,"hp":%d,"maxHp":%d,"hpPercent":%d,"status":%s,"types":%s,"boosts":{"atk":%d,"def":%d,"spa":%d,"spd":%d,"spe":%d},"ability":%s,"item":%s,"moves":%s,"fainted":%s,"isActive":%s,"evs":{"hp":%d,"atk":%d,"def":%d,"spa":%d,"spd":%d,"spe":%d},"ivs":{"hp":%d,"atk":%d,"def":%d,"spa":%d,"spd":%d,"spe":%d},"nature":"%s"}',
    m.speciesId,
    m.level,
    m.hp,
    m.maxHp,
    m.hpPercent,
    decodeStatus(m.status),
    formatTypesJson(m.types[1], m.types[2]),
    boosts.atk, boosts.def, boosts.spa, boosts.spd, boosts.spe,
    abilityJson,
    itemJson,
    movesJson,
    (m.hp == 0) and "true" or "false",
    isActive and "true" or "false",
    m.evs.hp, m.evs.atk, m.evs.def, m.evs.spa, m.evs.spd, m.evs.spe,
    m.ivs.hp, m.ivs.atk, m.ivs.def, m.ivs.spa, m.ivs.spd, m.ivs.spe,
    m.nature
  )
end

-- Read BattlePokemon struct at gBattleMons + battler * 0x58
local function readBattleMonJson(battlerIdx, isActive, hidePrivate, partyBaseAddr)
  if not RAM.gBattleMons then return "null" end
  local base = RAM.gBattleMons + (battlerIdx * BATTLE_MON_SIZE)
  local speciesId = emu:read16(base + 0x00)
  if speciesId == 0 or speciesId > 411 then return "null" end

  local hp = emu:read16(base + 0x28)
  local maxHp = emu:read16(base + 0x2C)
  if maxHp == 0 then maxHp = 1 end
  local level = emu:read8(base + 0x2A)
  if level == 0 then level = 50 end

  local moves = {}
  local pps = {}
  for i = 0, 3 do
    moves[i + 1] = emu:read16(base + 0x0C + (i * 2))
    pps[i + 1] = emu:read8(base + 0x24 + i)
  end

  local ivWord = emu:read32(base + 0x14)
  local abilityId = emu:read8(base + 0x20)
  local t0 = emu:read8(base + 0x21)
  local t1 = emu:read8(base + 0x22)
  local itemId = emu:read16(base + 0x2E)
  local status1 = emu:read32(base + 0x4C)
  local personality = emu:read32(base + 0x48)

  local atkStage = emu:read8(base + 0x18 + 1) - 6
  local defStage = emu:read8(base + 0x18 + 2) - 6
  local speStage = emu:read8(base + 0x18 + 3) - 6
  local spaStage = emu:read8(base + 0x18 + 4) - 6
  local spdStage = emu:read8(base + 0x18 + 5) - 6

  local evs = { hp = 0, atk = 0, def = 0, spa = 0, spd = 0, spe = 0 }
  if partyBaseAddr and RAM.gBattlerPartyIndexes then
    local pIdx = readBattlerPartyIndex(battlerIdx)
    if pIdx < PARTY_SIZE then
      local pMon = decryptPartyMon(partyBaseAddr + (pIdx * PARTY_MON_SIZE), pIdx, (battlerIdx == 1) and "E" or "P")
      if pMon then evs = pMon.evs end
    end
  end

  local m = {
    speciesId = speciesId,
    itemId = itemId,
    abilityId = abilityId,
    level = level,
    hp = hp,
    maxHp = maxHp,
    hpPercent = math.floor((hp * 100) / maxHp),
    status = status1,
    moves = moves,
    pps = pps,
    evs = evs,
    ivs = {
      hp = ivWord & 0x1F,
      atk = (ivWord >> 5) & 0x1F,
      def = (ivWord >> 10) & 0x1F,
      spe = (ivWord >> 15) & 0x1F,
      spa = (ivWord >> 20) & 0x1F,
      spd = (ivWord >> 25) & 0x1F,
    },
    boosts = { atk = atkStage, def = defStage, spa = spaStage, spd = spdStage, spe = speStage },
    nature = NATURES[(personality % 25) + 1] or "Hardy",
    types = { t0, t1 },
  }

  return monDataToJson(m, isActive, hidePrivate), m
end

local function readPartyJson(baseAddr, activeIdx, hidePrivate, sideLabel)
  if not baseAddr then return "[]", 0, {} end
  local parts = {}
  local ramSlots = {}
  local aliveBench = 0
  local jsonIdx = 0
  for i = 0, PARTY_SIZE - 1 do
    local addr = baseAddr + (i * PARTY_MON_SIZE)
    local m = decryptPartyMon(addr, i, sideLabel)
    if m then
      local isAct = (i == activeIdx)
      if (not isAct) and m.hp > 0 then
        aliveBench = aliveBench + 1
      end
      ramSlots[jsonIdx] = i
      jsonIdx = jsonIdx + 1
      table.insert(parts, monDataToJson(m, isAct, hidePrivate and (not isAct)))
    end
  end
  return "[" .. table.concat(parts, ",") .. "]", aliveBench, ramSlots
end

local function logEnemyState(tag)
  if not RAM.gEnemyParty then return end
  local activeIdx = RAM.gBattlerPartyIndexes and readBattlerPartyIndex(1) or -1
  local b1 = RAM.gBattleMons and (RAM.gBattleMons + BATTLE_MON_SIZE) or 0
  local bSpec = b1 ~= 0 and emu:read16(b1 + 0x00) or 0
  local bLv = b1 ~= 0 and emu:read8(b1 + 0x2A) or 0
  local bHp = b1 ~= 0 and emu:read16(b1 + 0x28) or 0
  local parts = {}
  for i = 0, PARTY_SIZE - 1 do
    local m = decryptPartyMon(RAM.gEnemyParty + (i * PARTY_MON_SIZE), i, "E")
    if m then
      table.insert(parts, string.format("%d:Species:%d(Lv%d,HP%d)", i, m.speciesId, m.level, m.hp))
    end
  end
  console:log(string.format(
    "[EmeraldBot][DIAG %s] activeIdx=%d battleMon=Species:%d(Lv%d,HP%d) party=[%s]",
    tag, activeIdx, bSpec, bLv, bHp, table.concat(parts, ", ")
  ))
end

local function logForcedSwitchDiag(phaseTag, oldAiSlot, newAiSlot)
  if not RAM.gEnemyParty then return end
  local activeIdx = RAM.gBattlerPartyIndexes and readBattlerPartyIndex(1) or -1
  local b1 = RAM.gBattleMons and (RAM.gBattleMons + BATTLE_MON_SIZE) or 0
  local bSpec = b1 ~= 0 and emu:read16(b1 + 0x00) or 0
  local bHp = b1 ~= 0 and emu:read16(b1 + 0x28) or 0
  local bMaxHp = b1 ~= 0 and emu:read16(b1 + 0x2C) or 0
  local parts = {}
  for i = 0, PARTY_SIZE - 1 do
    local addr = RAM.gEnemyParty + (i * PARTY_MON_SIZE)
    local m = decryptPartyMon(addr, i, "E")
    if m then
      table.insert(parts, string.format("%d:Sp%d(HP %d/%d)", i, m.speciesId, m.hp, m.maxHp))
    else
      local pers = emu:read32(addr + 0x00)
      if pers ~= 0 then
        local rLv = emu:read8(addr + 0x54)
        local rHp = emu:read16(addr + 0x56)
        local rMaxHp = emu:read16(addr + 0x58)
        table.insert(parts, string.format("%d:NIL(Lv%d,HP %d/%d)", i, rLv, rHp, rMaxHp))
      end
    end
  end
  console:log(string.format(
    "[EmeraldBot][DIAG FORCED_SWITCH_%s] aiSlot=%s->%s activeIdx=%d battleMon=Sp%d(HP %d/%d) rawParty=[%s]",
    phaseTag, tostring(oldAiSlot), tostring(newAiSlot), activeIdx, bSpec, bHp, bMaxHp, table.concat(parts, ", ")
  ))
end

local function syncBattleMonFromPartySlot0(reasonTag)
  if not RAM.gBattleMons or not RAM.gEnemyParty then return false end
  local addr0 = RAM.gEnemyParty
  local b1 = RAM.gBattleMons + BATTLE_MON_SIZE
  local curSpecies = emu:read16(b1 + 0x00)
  if curSpecies == 0 then return false end

  local newMon = decryptPartyMon(addr0, 0, "E")
  if not newMon then return false end

  local curLevel = emu:read8(b1 + 0x2A)
  local curMaxHp = emu:read16(b1 + 0x2C)
  local activeIdx = readBattlerPartyIndex(1)

  if curSpecies ~= newMon.speciesId or curLevel ~= newMon.level or curMaxHp ~= newMon.maxHp or activeIdx ~= 0 then
    if RAM.gBattlerPartyIndexes and activeIdx ~= 0 then
      writeBattlerPartyIndex(1, 0)
    end
    emu:write16(b1 + 0x00, newMon.speciesId)
    emu:write16(b1 + 0x02, newMon.atk)
    emu:write16(b1 + 0x04, newMon.def)
    emu:write16(b1 + 0x06, newMon.spe)
    emu:write16(b1 + 0x08, newMon.spa)
    emu:write16(b1 + 0x0A, newMon.spd)
    for k = 0, 3 do
      emu:write16(b1 + 0x0C + (k * 2), newMon.moves[k + 1] or 0)
      emu:write8(b1 + 0x24 + k, newMon.pps[k + 1] or 0)
    end
    emu:write32(b1 + 0x14, newMon.ivWord)
    emu:write8(b1 + 0x20, newMon.abilityId)
    emu:write8(b1 + 0x21, newMon.types[1])
    emu:write8(b1 + 0x22, newMon.types[2])
    emu:write16(b1 + 0x28, newMon.hp)
    emu:write8(b1 + 0x2A, newMon.level)
    emu:write16(b1 + 0x2C, newMon.maxHp)
    emu:write16(b1 + 0x2E, newMon.itemId)
    emu:write32(b1 + 0x48, newMon.personality)
    emu:write32(b1 + 0x4C, newMon.status)
    emu:write32(b1 + 0x54, newMon.otId)
    for n = 0, 9 do
      emu:write8(b1 + 0x30 + n, emu:read8(addr0 + 0x08 + n))
    end
    emu:write8(b1 + 0x3A, 0xFF)
    console:log(string.format(
      "[EmeraldBot][DIAG RESYNC] (%s) gBattleMons[1] Species:%d(Lv%d,MaxHP%d,idx%d) -> Species:%d(Lv%d,MaxHP%d,idx0)",
      reasonTag, curSpecies, curLevel, curMaxHp, activeIdx, newMon.speciesId, newMon.level, newMon.maxHp
    ))
    return true
  end
  return false
end

local function swapEnemyPartySlot0(targetIdx)
  if not RAM.gEnemyParty or targetIdx <= 0 or targetIdx >= PARTY_SIZE then return end
  local addr0 = RAM.gEnemyParty
  local addrT = RAM.gEnemyParty + (targetIdx * PARTY_MON_SIZE)
  for i = 0, PARTY_MON_SIZE - 1, 4 do
    local w0 = emu:read32(addr0 + i)
    local wT = emu:read32(addrT + i)
    emu:write32(addr0 + i, wT)
    emu:write32(addrT + i, w0)
  end
  console:log("[EmeraldBot] Swapped gEnemyParty[0] <-> gEnemyParty[" .. targetIdx .. "]")
  syncBattleMonFromPartySlot0("AFTER_SWAP")
end

local function handleServerResponse(resp, rttMs)
  if pendingRequestType == "GET_CONFIG" then
    if resp:match('"type"%s*:%s*"CONFIG"') then
      local serverMode = resp:match('"mode"%s*:%s*"(%u+)"')
      if serverMode == "OPEN" or serverMode == "BLIND" then
        BOT_MODE = serverMode
      end
      local serverProfile = resp:match('"profile"%s*:%s*"([a-z]+)"')
      if serverProfile == "retail" or serverProfile == "modern" then
        ROM_PROFILE = serverProfile
      end
      applyOffsetsFromJson(resp, "server")
      configSyncedFromServer = true
    else
      console:log("[EmeraldBot] Unexpected response for GET_CONFIG: " .. tostring(resp))
    end
    pendingRequestType = nil
    pendingFrames = 0
    return
  end

  local okResp = resp:match('"ok"%s*:%s*true')
  if not okResp then
    local errMsg = resp:match('"error"%s*:%s*"([^"]+)"') or resp
    console:log("[EmeraldBot] Server returned error on " .. tostring(pendingRequestType) .. ": " .. errMsg)
    pendingRequestType = nil
    pendingFrames = 0
    return
  end

  if pendingRequestType == "SELECT_LEAD" then
    local leadIdx = tonumber(resp:match('"leadIndex"%s*:%s*(%d+)'))
    if leadIdx ~= nil then
      local realSlot = (pendingBotRamSlots and pendingBotRamSlots[leadIdx] ~= nil) and pendingBotRamSlots[leadIdx] or nil
      if realSlot == nil or realSlot < 0 or realSlot >= PARTY_SIZE then
        console:log(string.format("[EmeraldBot][DIAG] INVALID_RAM_SLOT on SELECT_LEAD: jsonIdx=%s ramSlot=%s", tostring(leadIdx), tostring(realSlot)))
      else
        console:log(string.format("[EmeraldBot] Server SELECT_LEAD -> jsonIdx=%d ramSlot=%d in %.2fms", leadIdx, realSlot, rttMs or 0))
        swapEnemyPartySlot0(realSlot)
        leadIntroGuardActive = true
        logEnemyState("AFTER_SELECT_LEAD")
      end
    end
  elseif pendingRequestType == "DECIDE_ACTION" or pendingRequestType == "FORCED_SWITCH" then
    local actionType = resp:match('"type"%s*:%s*"(%u+)"')
    local battleStructPtr = RAM.gBattleStruct and emu:read32(RAM.gBattleStruct) or 0
    if battleStructPtr == 0 then
      console:log("[EmeraldBot] WARNING: gBattleStruct ptr is 0; skipping RAM write.")
      pendingRequestType = nil
      pendingFrames = 0
      pendingBotRamSlots = nil
      return
    end

    if pendingRequestType == "FORCED_SWITCH" then
      if actionType == "SWITCH" then
        local jsonIdx = tonumber(resp:match('"partyIndex"%s*:%s*(%d+)'))
        local species = resp:match('"species"%s*:%s*"([^"]+)"') or "?"
        local realSlot = (jsonIdx ~= nil and pendingBotRamSlots) and pendingBotRamSlots[jsonIdx] or nil
        local targetMon = (realSlot ~= nil and RAM.gEnemyParty) and decryptPartyMon(RAM.gEnemyParty + (realSlot * PARTY_MON_SIZE), realSlot, "E") or nil
        if realSlot ~= nil and realSlot >= 0 and realSlot < PARTY_SIZE and targetMon and targetMon.hp > 0 then
          local oldAiSlot = emu:read8(battleStructPtr + BS_OFF_AI_MON_TO_SWITCH_INTO_ID + 1)
          emu:write8(battleStructPtr + BS_OFF_AI_MON_TO_SWITCH_INTO_ID + 1, realSlot)
          local newAiSlot = emu:read8(battleStructPtr + BS_OFF_AI_MON_TO_SWITCH_INTO_ID + 1)
          console:log(string.format(
            "[EmeraldBot] Applied FORCED_SWITCH -> jsonIdx=%d ramSlot=%d (%s) in %.2fms",
            jsonIdx, realSlot, species, rttMs or 0
          ))
          logForcedSwitchDiag("POST", oldAiSlot, newAiSlot)
        else
          console:log(string.format(
            "[EmeraldBot][DIAG] INVALID_RAM_SLOT on FORCED_SWITCH: jsonIdx=%s ramSlot=%s",
            tostring(jsonIdx), tostring(realSlot)
          ))
        end
      end
    elseif isInTurnActionSelection() then
      if actionType == "MOVE" then
        local moveIdx = tonumber(resp:match('"moveIndex"%s*:%s*(%d+)')) or 0
        local moveName = resp:match('"moveName"%s*:%s*"([^"]+)"') or "?"
        local targetSelf = (resp:match('"targetSelf"%s*:%s*true') ~= nil)
        local moveId = emu:read16(RAM.gBattleMons + BATTLE_MON_SIZE + 0x0C + (moveIdx * 2))

        emu:write8(RAM.gChosenActionByBattler + 1, B_ACTION_USE_MOVE)
        emu:write8(battleStructPtr + BS_OFF_CHOSEN_MOVE_POSITIONS + 1, moveIdx)
        emu:write16(RAM.gChosenMoveByBattler + 2, moveId)
        emu:write8(battleStructPtr + BS_OFF_MOVE_TARGET + 1, targetSelf and 1 or 0)
        emu:write8(battleStructPtr + BS_OFF_MON_TO_SWITCH_INTO_ID + 1, PARTY_SIZE)

        console:log(string.format(
          "[EmeraldBot] Turn %d Applied MOVE #%d (%s, id=%d, target=%d) in %.2fms (%df)",
          turnCounter, moveIdx, moveName, moveId, targetSelf and 1 or 0, rttMs or 0, pendingFrames
        ))
      elseif actionType == "SWITCH" then
        local jsonIdx = tonumber(resp:match('"partyIndex"%s*:%s*(%d+)'))
        local species = resp:match('"species"%s*:%s*"([^"]+)"') or "?"
        local activeSlot = readBattlerPartyIndex(1)
        local realSlot = (jsonIdx ~= nil and pendingBotRamSlots) and pendingBotRamSlots[jsonIdx] or nil
        local targetMon = (realSlot ~= nil and RAM.gEnemyParty) and decryptPartyMon(RAM.gEnemyParty + (realSlot * PARTY_MON_SIZE), realSlot, "E") or nil
        if realSlot ~= nil and realSlot >= 0 and realSlot < PARTY_SIZE and realSlot ~= activeSlot and targetMon and targetMon.hp > 0 then
          emu:write8(RAM.gChosenActionByBattler + 1, B_ACTION_SWITCH)
          emu:write8(battleStructPtr + BS_OFF_BATTLER_PARTY_INDEXES + 1, activeSlot)
          emu:write8(battleStructPtr + BS_OFF_MON_TO_SWITCH_INTO_ID + 1, realSlot)
          emu:write8(battleStructPtr + BS_OFF_AI_MON_TO_SWITCH_INTO_ID + 1, realSlot)
          console:log(string.format(
            "[EmeraldBot] Turn %d Applied SWITCH -> jsonIdx=%d ramSlot=%d (%s, from slot %d) in %.2fms (%df)",
            turnCounter, jsonIdx, realSlot, species, activeSlot, rttMs or 0, pendingFrames
          ))
        else
          console:log(string.format(
            "[EmeraldBot][DIAG] INVALID_RAM_SLOT on SWITCH: jsonIdx=%s ramSlot=%s activeSlot=%d",
            tostring(jsonIdx), tostring(realSlot), activeSlot
          ))
        end
      end
    else
      local comm1 = RAM.gBattleCommunication and emu:read8(RAM.gBattleCommunication + 1) or -1
      console:log(string.format(
        "[EmeraldBot][DIAG] Turn %d skipped RAM write (comm1=%d, rtt=%.2fms, frames=%d).",
        turnCounter, comm1, rttMs or 0, pendingFrames
      ))
    end
  end

  pendingRequestType = nil
  pendingFrames = 0
  pendingBotRamSlots = nil
end

local function handleSelectLead()
  local botPartyJson, _, ramSlots = readPartyJson(RAM.gEnemyParty, 0, false, "E")
  if botPartyJson == "[]" then return false end

  local playerLeadJson = "null"
  if BOT_MODE == "OPEN" then
    playerLeadJson = readBattleMonJson(0, true, false, RAM.gPlayerParty)
    if playerLeadJson == "null" and RAM.gPlayerParty then
      local pm = decryptPartyMon(RAM.gPlayerParty, 0, "P")
      if pm then playerLeadJson = monDataToJson(pm, true, false) end
    end
  end

  local req = string.format(
    '{"type":"SELECT_LEAD","mode":"%s","botParty":%s,"playerLead":%s}',
    BOT_MODE, botPartyJson, playerLeadJson
  )
  console:log("[EmeraldBot] Sending SELECT_LEAD...")
  pendingBotRamSlots = ramSlots
  if sendJsonAsync(req) then
    pendingRequestType = "SELECT_LEAD"
    pendingFrames = 0
    local syncResp, rttMs = waitForJsonResponse(80)
    if syncResp then
      handleServerResponse(syncResp, rttMs)
      return true
    end
    -- Stale socket from previous battle may have dropped after send; reconnect once and retry
    console:log("[EmeraldBot] SELECT_LEAD no immediate reply; reconnecting and retrying once...")
    closeSocket()
    if sendJsonAsync(req) then
      pendingRequestType = "SELECT_LEAD"
      pendingFrames = 0
      syncResp, rttMs = waitForJsonResponse(80)
      if syncResp then
        handleServerResponse(syncResp, rttMs)
      end
    else
      pendingRequestType = nil
      pendingBotRamSlots = nil
      console:log("[EmeraldBot] Server offline on SELECT_LEAD retry; using vanilla lead.")
    end
  else
    pendingBotRamSlots = nil
    console:log("[EmeraldBot] Server offline on SELECT_LEAD; using vanilla lead.")
  end
  return true
end

local function buildObservationJson(forceSwitch)
  local botActiveIdx = readBattlerPartyIndex(1)
  local playerActiveIdx = readBattlerPartyIndex(0)

  local botActiveJson, botMon = readBattleMonJson(1, true, false, RAM.gEnemyParty)
  local playerPartyArg = (BOT_MODE == "OPEN") and RAM.gPlayerParty or nil
  local playerActiveJson, playerMon = readBattleMonJson(0, true, BOT_MODE == "BLIND", playerPartyArg)
  if botActiveJson == "null" or playerActiveJson == "null" then return nil end

  local botPartyJson, aliveBench, botRamSlots = readPartyJson(RAM.gEnemyParty, botActiveIdx, false, "E")
  local playerPartyJson = (BOT_MODE == "OPEN")
    and readPartyJson(RAM.gPlayerParty, playerActiveIdx, false, "P")
    or ("[" .. playerActiveJson .. "]")

  local botSpikes, botReflect, botLight = readSideTimers(1)
  local plSpikes, plReflect, plLight = readSideTimers(0)
  local weather = readWeatherName()

  local obsJson = string.format(
    '{"turn":%d,"mode":"%s","weather":"%s","forceSwitch":%s,"botSide":{"active":%s,"party":%s,"spikesLayers":%d,"reflectTurns":%d,"lightScreenTurns":%d},"playerSide":{"active":%s,"party":%s,"spikesLayers":%d,"reflectTurns":%d,"lightScreenTurns":%d},"recentEvents":[]}',
    math.max(1, turnCounter), BOT_MODE, weather, forceSwitch and "true" or "false",
    botActiveJson, botPartyJson, botSpikes, botReflect, botLight,
    playerActiveJson, playerPartyJson, plSpikes, plReflect, plLight
  )
  return obsJson, botMon, playerMon, aliveBench, botRamSlots
end

local function handleTurnOrForcedSwitch()
  if pendingRequestType then return end

  -- 1. Check Forced Switch while AI mon fainted (before OpponentHandleChoosePokemon runs)
  if RAM.gBattleMons and RAM.gBattleStruct then
    local botBase = RAM.gBattleMons + BATTLE_MON_SIZE
    local botSpecies = emu:read16(botBase + 0x00)
    local botHp = emu:read16(botBase + 0x28)
    if botSpecies ~= 0 and botHp > 0 then
      battleActiveMonSeenAlive = true
    end
    if battleActiveMonSeenAlive and botSpecies ~= 0 and botHp == 0 then
      if not forcedSwitchSentForFaint then
        local battleStructPtr = emu:read32(RAM.gBattleStruct)
        local aiSwitchSlot = (battleStructPtr ~= 0) and emu:read8(battleStructPtr + BS_OFF_AI_MON_TO_SWITCH_INTO_ID + 1) or PARTY_SIZE
        if aiSwitchSlot == PARTY_SIZE then
          local obsJson, _, _, aliveBench, botRamSlots = buildObservationJson(true)
          if obsJson and aliveBench > 0 then
            forcedSwitchSentForFaint = true
            pendingBotRamSlots = botRamSlots
            logEnemyState("FORCED_SWITCH")
            logForcedSwitchDiag("PRE", aiSwitchSlot, aiSwitchSlot)
            local req = string.format('{"type":"DECIDE_ACTION","observation":%s,"deterministic":true}', obsJson)
            console:log(string.format("[EmeraldBot] Sending FORCED_SWITCH (%d bench alive)...", aliveBench))
            if sendJsonAsync(req) then
              pendingRequestType = "FORCED_SWITCH"
              pendingFrames = 0
              local syncResp, rttMs = waitForJsonResponse(50)
              if syncResp then
                handleServerResponse(syncResp, rttMs)
              end
            else
              pendingBotRamSlots = nil
              console:log("[EmeraldBot] Server offline on FORCED_SWITCH; vanilla AI fallback.")
            end
          end
        end
      end
      return
    else
      forcedSwitchSentForFaint = false
    end
  end

  -- 2. Normal Turn Action Selection: trigger ONCE per turn when AI finishes vanilla selection & awaits player
  local inSelection = isInTurnActionSelection()
  if not inSelection then
    actionRequestedForTurn = false
    return
  end

  local comm1 = RAM.gBattleCommunication and emu:read8(RAM.gBattleCommunication + 1) or 0
  if comm1 < STATE_WAIT_ACTION_CONFIRMED_STANDBY then
    actionRequestedForTurn = false
    return
  end

  if actionRequestedForTurn then return end
  if comm1 ~= STATE_WAIT_ACTION_CONFIRMED_STANDBY and comm1 ~= STATE_WAIT_ACTION_CONFIRMED then return end

  -- Skip decision override if AI is locked into multi-turn or recharge move
  local status2 = emu:read32(RAM.gBattleMons + BATTLE_MON_SIZE + 0x50)
  if (status2 & (STATUS2_MULTIPLETURNS | STATUS2_RECHARGE)) ~= 0 then
    actionRequestedForTurn = true
    return
  end

  turnCounter = turnCounter + 1
  if turnCounter == 1 then
    if leadIntroGuardActive then
      syncBattleMonFromPartySlot0("PRE_TURN_1")
      leadIntroGuardActive = false
    end
    logEnemyState("TURN_1")
  end
  local obsJson, botMon, playerMon, _, botRamSlots = buildObservationJson(false)
  if not obsJson then
    turnCounter = turnCounter - 1
    return
  end

  actionRequestedForTurn = true
  pendingBotRamSlots = botRamSlots
  local req = string.format('{"type":"DECIDE_ACTION","observation":%s}', obsJson)
  console:log(string.format(
    "[EmeraldBot] Turn %d Sending DECIDE_ACTION (Bot=Species:%d %d%% vs Player=Species:%d %d%%)...",
    turnCounter, botMon.speciesId, botMon.hpPercent, playerMon.speciesId, playerMon.hpPercent
  ))
  if sendJsonAsync(req) then
    pendingRequestType = "DECIDE_ACTION"
    pendingFrames = 0
    local syncResp, rttMs = waitForJsonResponse(80)
    if syncResp then
      handleServerResponse(syncResp, rttMs)
    end
  else
    pendingBotRamSlots = nil
    console:log("[EmeraldBot] Server offline on DECIDE_ACTION; vanilla AI fallback.")
  end
end

local function onFrame()
  frameCount = frameCount + 1
  if frameCount == 60 then
    local f = RAM.gBattleTypeFlags and emu:read32(RAM.gBattleTypeFlags) or -1
    local o = RAM.gBattleOutcome and emu:read8(RAM.gBattleOutcome) or -1
    console:log(string.format("[EmeraldBot] Heartbeat: configured=%s, flags=0x%X, outcome=%d", tostring(RAM.configured), f, o))
  end

  -- Handle pending GET_CONFIG response non-blockingly before battle checks
  if pendingRequestType == "GET_CONFIG" then
    pendingFrames = pendingFrames + 1
    local resp = pollJsonResponse()
    if resp then
      handleServerResponse(resp)
    elseif pendingFrames > 30 then
      pendingRequestType = nil
      pendingFrames = 0
      closeSocket()
    end
    if not RAM.configured then return end
  end

  -- If offsets not loaded locally, or mode not yet synced with server, poll GET_CONFIG every ~120 frames
  if (not RAM.configured or not configSyncedFromServer) and not pendingRequestType then
    if frameCount - lastConfigAttemptFrame >= 120 then
      lastConfigAttemptFrame = frameCount
      if sendJsonAsync(string.format('{"type":"GET_CONFIG","profile":"%s"}', ROM_PROFILE)) then
        pendingRequestType = "GET_CONFIG"
        pendingFrames = 0
      end
    end
  end

  if not RAM.configured then return end

  local inBattle = isInTrainerBattle()
  if not inBattle then
    if inTrainerBattlePrev then
      local outcome = RAM.gBattleOutcome and emu:read8(RAM.gBattleOutcome) or 0
      console:log(string.format("[EmeraldBot] Trainer battle ended (outcome=%d).", outcome))
    end
    inTrainerBattlePrev = false
    leadSelectedForBattle = false
    leadIntroGuardActive = false
    actionRequestedForTurn = false
    forcedSwitchSentForFaint = false
    battleActiveMonSeenAlive = false
    pendingRequestType = nil
    pendingFrames = 0
    pendingBotRamSlots = nil
    turnCounter = 0
    return
  end

  if not inTrainerBattlePrev then
    inTrainerBattlePrev = true
    local detectedProfile = detectRomProfile()
    if detectedProfile ~= ROM_PROFILE then
      console:log(string.format("[EmeraldBot] ROM profile changed (%s -> %s); reloading offsets...", ROM_PROFILE, detectedProfile))
      ROM_PROFILE = detectedProfile
      configSyncedFromServer = false
      loadOffsets()
    end
    local flags = RAM.gBattleTypeFlags and emu:read32(RAM.gBattleTypeFlags) or 0
    console:log(string.format("[EmeraldBot] Trainer battle detected! (profile=%s, mode=%s, flags=0x%X)", ROM_PROFILE, BOT_MODE, flags))
    ensureConnected()
  end

  enforceSetMode()

  if not leadSelectedForBattle then
    if handleSelectLead() then
      leadSelectedForBattle = true
    end
  end

  if leadIntroGuardActive and turnCounter == 0 and not isInTurnActionSelection() then
    syncBattleMonFromPartySlot0("INTRO_GUARD")
  end

  if pendingRequestType then
    pendingFrames = pendingFrames + 1
    local resp = pollJsonResponse()
    if resp then
      handleServerResponse(resp)
    elseif pendingFrames > 30 then
      console:log("[EmeraldBot] Timeout waiting for " .. tostring(pendingRequestType) .. "; vanilla AI fallback.")
      pendingRequestType = nil
      pendingFrames = 0
      closeSocket()
    end
  else
    handleTurnOrForcedSwitch()
  end
end

loadOffsets()
if _G.EMERALD_BOT_CB_ID and callbacks and callbacks.remove then
  callbacks:remove(_G.EMERALD_BOT_CB_ID)
end
_G.EMERALD_BOT_CB_ID = callbacks:add("frame", onFrame)
console:log("[EmeraldBot] mGBA Lua bridge initialized.")
