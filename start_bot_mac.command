#!/usr/bin/env bash
set -u

cd "$(dirname "$0")" || exit 1

echo "=========================================="
echo "   Pokemon Emerald Battle Bot (v2.1)"
echo "=========================================="
echo ""

NODE_BIN=""
if [ -x "./runtime/node" ]; then
  NODE_BIN="./runtime/node"
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
fi

if [ -z "$NODE_BIN" ]; then
  echo "[LOI] Khong tim thay Node.js (runtime/node hoac node he thong)."
  echo "Vui long tai va cai dat Node.js (ban LTS) tai:"
  echo "  https://nodejs.org/"
  echo ""
  read -r -p "Nhan Enter de dong cua so..."
  exit 1
fi

USE_PORTABLE_DIST=0
if [ -f "dist/server.js" ] && [ -d "node_modules" ]; then
  USE_PORTABLE_DIST=1
elif [ ! -d "node_modules" ]; then
  echo "[Setup] Lan dau chay: dang cai dat thu vien (npm install)..."
  npm install || {
    echo ""
    echo "[LOI] npm install that bai. Vui long kiem tra ket noi mang."
    read -r -p "Nhan Enter de dong cua so..."
    exit 1
  }
  echo ""
fi

echo "Chon che do choi:"
echo "  [1] OPEN Mode  (Mac dinh - bot thay doi hinh cua ban)"
echo "  [2] BLIND Mode (Suong mu - bot tu doan bai theo luot)"
echo ""
read -r -p "Nhap lua chon [1 hoac 2, Enter = 1]: " choice

if [ "${choice:-1}" = "2" ]; then
  export BOT_MODE="BLIND"
else
  export BOT_MODE="OPEN"
fi

LUA_ABS_PATH="$(pwd)/lua/emerald_bridge.lua"
LUA_ESCAPED="${LUA_ABS_PATH//\\/\\\\}"
LUA_ESCAPED="${LUA_ESCAPED//\"/\\\"}"
DOFILE_CMD="dofile(\"$LUA_ESCAPED\")"

COPIED_MSG=""
if command -v pbcopy >/dev/null 2>&1; then
  printf '%s' "$DOFILE_CMD" | pbcopy && COPIED_MSG=" (da tu dong copy vao clipboard!)"
fi

echo ""
echo "------------------------------------------"
echo "Dang khoi dong server ($BOT_MODE Mode) tai 127.0.0.1:8765..."
echo "Lenh nap script trong mGBA${COPIED_MSG}:"
echo "  $DOFILE_CMD"
echo ""
echo "Buoc tiep theo trong mGBA:"
echo "  1. Mo ROM Pokemon Emerald (US - BPEE)."
echo "  2. Mo mGBA -> Tools -> Scripting... -> click o '>' -> Cmd+V -> Enter."
echo "  (Hoac dung File -> Load script... va chon lua/emerald_bridge.lua)"
echo ""
echo "De dung bot: nhan Ctrl+C hoac dong cua so nay."
echo "------------------------------------------"
echo ""

if [ "$USE_PORTABLE_DIST" -eq 1 ]; then
  "$NODE_BIN" dist/server.js
else
  npm run server
fi

status=$?
if [ "$status" -ne 0 ]; then
  echo ""
  echo "[LOI] Server dung dot ngot (ma loi: $status)."
  read -r -p "Nhan Enter de dong cua so..."
fi
