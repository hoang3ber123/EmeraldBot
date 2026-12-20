# Pokémon Emerald Battle Bot

Bot chiến đấu chiến thuật cho **Pokémon Emerald (US - BPEE)** kết hợp Expectimax 4 tầng, tính toán sát thương chuẩn Generation 3 và cầu nối trực tiếp vào trình giả lập **mGBA**.

---

## 1. Hướng dẫn nhanh (Bản Portable — Không cần cài Node.js)

### Bước 1: Tải bản Portable & mGBA
1. Cài đặt trình giả lập **mGBA** tại [https://mgba.io/](https://mgba.io/).
2. Vào mục [**Releases**](https://github.com/hoang3ber123/EmeraldBot/releases) trên GitHub và tải đúng file `.zip` cho máy của bạn (đã đóng gói sẵn Node.js):
   - **Windows (64-bit):** `EmeraldBot-Windows-x64.zip`
   - **macOS (Apple Silicon M1/M2/M3/M4):** `EmeraldBot-macOS-arm64.zip`
   - **macOS (Intel):** `EmeraldBot-macOS-x64.zip`
3. Giải nén file `.zip` vừa tải ra một thư mục bất kỳ.

### Bước 2: Bật bộ não Bot (bấm đúp)
- **Trên Windows:** Bấm đúp file `start_bot_windows.bat`.
  - *SmartScreen:* nếu có cảnh báo, bấm **More info → Run anyway**.
- **Trên macOS:** Bấm đúp file `start_bot_mac.command`.
  - *Gatekeeper:* nếu lần đầu bị chặn, **chuột phải (hoặc Control + click)** vào `start_bot_mac.command` → chọn **Open** → **Open** *(hoặc mở Terminal chạy `chmod +x start_bot_mac.command` nếu mất quyền thực thi)*.
- Chọn chế độ chơi trong cửa sổ vừa mở:
  - `[1] OPEN Mode` *(Mặc định)*: Bot nhìn thấy đội hình của bạn (độ khó cao nhất).
  - `[2] BLIND Mode` *(Sương mù)*: Bot chỉ biết thông tin đã lộ trên sân và tự suy luận đội hình còn lại.
- Giữ cửa sổ launcher mở trong suốt quá trình chơi. Muốn tắt bot, bấm `Ctrl+C` hoặc đóng cửa sổ đó.

### Bước 3: Kết nối trong mGBA
1. Mở **mGBA** → `File → Load ROM...` và chọn file ROM **Pokémon Emerald (US - BPEE)** (`.gba`) của bạn.
2. Vào `Tools → Scripting...`, click vào ô nhập lệnh `>` ở phía dưới, bấm **`Cmd+V` (macOS) hoặc `Ctrl+V` (Windows)** rồi nhấn **Enter** (lệnh `dofile(...)` đã được launcher tự động copy sẵn vào clipboard).
   - *Cách dự phòng:* Mở `File → Load script...` và chọn `lua/emerald_bridge.lua` *(trên macOS cần bấm vào cửa sổ Scripting trước rồi nhìn thanh menu trên cùng màn hình)*.
3. Khi thấy `[EmeraldBot] mGBA Lua bridge initialized.` và `[EmeraldBot] Offsets loaded (... symbols)` là sẵn sàng — vào trận Trainer bot sẽ tự điều khiển đối thủ.

---

## 2. Hướng dẫn cho Developer (Cài bằng Node.js + npm)

Yêu cầu: **Node.js LTS** ([https://nodejs.org/](https://nodejs.org/)).

```bash
git clone https://github.com/hoang3ber123/EmeraldBot.git
cd EmeraldBot
npm install

# Chạy TCP server (mặc định BOT_MODE=OPEN trên 127.0.0.1:8765)
npm run server

# Hoặc chạy ở chế độ BLIND
BOT_MODE=BLIND npm run server
```

Các lệnh build, kiểm thử & đóng gói:
- `npm run build` — kiểm tra TypeScript (`tsc --noEmit`)
- `npm run build:dist` — biên dịch ra `dist/`
- `npm test` — chạy toàn bộ unit tests (`vitest`)
- `npm run arena` — chạy đấu trường tự luyện (OPEN + BLIND vs AI gốc)
- `npm run e4:gauntlet` — chạy giải đấu vòng tròn Tứ Đại Thiên Vương + Champion
- `node scripts/package_portable.mjs` — đóng gói bản Portable vào `release/`

---

## 3. Lưu ý & Giới hạn hiện tại

- **Không kèm ROM hay file save:** Dự án không phân phối ROM `.gba` hay file save `.sav`; bạn cần tự chuẩn bị ROM Pokémon Emerald (US - BPEE) hợp lệ.
- **ROM hỗ trợ (`retail` & `modern`):** Bot mặc định dùng bộ địa chỉ **Pokémon Emerald (US - BPEE) bản gốc sạch (retail)** và tự nhận diện sang profile `modern` nếu bạn dùng `pokeemerald_modern.gba`. Các bản ROM hack, bản JP (`BPEJ`), EU (`BPE...` khác vùng) hoặc bản Việt hóa thay đổi cấu trúc/địa chỉ sẽ có thể bị lệch RAM.
  - *Cách tự kiểm tra nhanh ROM sạch US-BPEE:* trong mGBA vào `Tools -> Game info...` (hoặc kiểm tra Game Code ở offset `0xAC` phải là `BPEE`; bản Emerald US 1.0 sạch có CRC32 `1F1C08FB`, SHA-1 `F3AE088181BF583E55DAF962A92BB46F4F1D07B7`).
- **Chỉ hỗ trợ trận đơn 1v1:** Hiện tại cầu nối mGBA và bộ não Expectimax chỉ hỗ trợ trận đấu đơn (1v1), chưa hỗ trợ trận đôi 2v2 (ví dụ Tate & Liza).
- **Không tách lẻ `lua/emerald_bridge.lua`:** Luôn giữ nguyên `emerald_bridge.lua` bên trong thư mục `lua/` đi kèm thư mục `data/` của dự án (hoặc giữ server đang chạy để script tự đồng bộ qua `GET_CONFIG`).
- **Tự tạo lại offset cho ROM khác:** Nếu dùng một bản build `pokeemerald` khác bị lệch địa chỉ RAM, hãy đặt file `.sym` tương ứng vào `data/pokeemerald.sym` và chạy `npm run parse:symbols` để sinh lại `data/emerald_ram_offsets.json`.
