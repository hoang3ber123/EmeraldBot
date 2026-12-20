# Pokémon Emerald Battle Bot

Bot chiến đấu chiến thuật cho **Pokémon Emerald (US - BPEE)** kết hợp Expectimax 4 tầng, tính toán sát thương chuẩn Generation 3 và cầu nối trực tiếp vào trình giả lập **mGBA**.

---

## 1. Hướng dẫn nhanh (Không cần biết code)

### Bước 1: Chuẩn bị
1. Cài đặt **Node.js** (bản LTS) tại [https://nodejs.org/](https://nodejs.org/) nếu máy chưa có.
2. Cài đặt trình giả lập **mGBA** tại [https://mgba.io/](https://mgba.io/).
3. Tải bản mới nhất từ nhánh **`main`** (hoặc mục **Releases** mới nhất trên GitHub): bấm **Code → Download ZIP** trên nhánh `main`, sau đó giải nén ra một thư mục bất kỳ.

### Bước 2: Bật bộ não Bot (bấm đúp)
- **Trên Windows:** Bấm đúp file `start_bot_windows.bat`.
  - *Nếu Windows SmartScreen hiện cảnh báo:* bấm **More info → Run anyway**.
- **Trên macOS:** Bấm đúp file `start_bot_mac.command`.
  - *Nếu lần đầu macOS chặn quyền mở file:* **chuột phải (hoặc giữ Control + click)** vào `start_bot_mac.command` → chọn **Open** → **Open**.
  - *Nếu tải ZIP làm mất quyền thực thi:* mở Terminal tại thư mục vừa giải nén chạy `chmod +x start_bot_mac.command`, hoặc gõ `bash ` rồi kéo thả file `start_bot_mac.command` vào Terminal và nhấn Enter.
- Lần đầu chạy, launcher sẽ tự động tải thư viện (`npm install`), sau đó hiện menu chọn chế độ:
  - `[1] OPEN Mode` *(Mặc định)*: Bot nhìn thấy đội hình của bạn (độ khó cao nhất).
  - `[2] BLIND Mode` *(Sương mù)*: Bot chỉ biết thông tin đã lộ trên sân và tự suy luận đội hình còn lại.
- Giữ cửa sổ launcher mở trong suốt quá trình chơi. Muốn tắt bot, bấm `Ctrl+C` hoặc đóng cửa sổ đó.

### Bước 3: Kết nối trong mGBA
1. Mở **mGBA** → `File → Load ROM...` và chọn file ROM **Pokémon Emerald (US - BPEE)** (`.gba`) của bạn.
2. Vào `Tools → Scripting...`, click vào ô nhập lệnh `>` ở phía dưới, bấm **`Cmd+V` (macOS) hoặc `Ctrl+V` (Windows)** rồi nhấn **Enter** (lệnh `dofile(...)` đã được launcher tự động copy sẵn vào clipboard).
   - *Cách dự phòng:* Mở `File → Load script...` và chọn `lua/emerald_bridge.lua` *(trên macOS cần bấm vào cửa sổ Scripting trước rồi nhìn thanh menu trên cùng màn hình)*.
3. Khi thấy `[EmeraldBot] mGBA Lua bridge initialized.` và `[EmeraldBot] Offsets loaded (... symbols)` là sẵn sàng — vào trận Trainer bot sẽ tự điều khiển đối thủ.

---

## 2. Hướng dẫn ngắn cho Developer

```bash
git clone https://github.com/hoang3ber123/EmeraldBot.git
cd EmeraldBot
npm install

# Chạy TCP server (mặc định BOT_MODE=OPEN trên 127.0.0.1:8765)
npm run server

# Hoặc chạy ở chế độ BLIND
BOT_MODE=BLIND npm run server
```

Các lệnh kiểm thử & benchmark khác:
- `npm run build` — kiểm tra TypeScript (`tsc --noEmit`)
- `npm test` — chạy toàn bộ unit tests (`vitest`)
- `npm run arena` — chạy đấu trường tự luyện (OPEN + BLIND vs AI gốc)
- `npm run e4:gauntlet` — chạy giải đấu vòng tròn Tứ Đại Thiên Vương + Champion

---

## 3. Lưu ý & Giới hạn hiện tại

- **Không kèm ROM hay file save:** Dự án không phân phối ROM `.gba` hay file save `.sav`; bạn cần tự chuẩn bị ROM Pokémon Emerald (US - BPEE) hợp lệ.
- **Chỉ hỗ trợ trận đơn 1v1:** Hiện tại cầu nối mGBA và bộ não Expectimax chỉ hỗ trợ trận đấu đơn (1v1), chưa hỗ trợ trận đôi 2v2 (ví dụ Tate & Liza).
- **Không tách lẻ `lua/emerald_bridge.lua`:** Luôn giữ nguyên `emerald_bridge.lua` bên trong thư mục `lua/` đi kèm thư mục `data/` của dự án để script tự động tìm và nạp đúng `data/emerald_ram_offsets.json`.
- **Cấu hình địa chỉ RAM (`data/emerald_ram_offsets.json`):** File offset hiện tại được trích xuất từ `pokeemerald_modern.elf`. Nếu bạn dùng một bản ROM Emerald US khác bị lệch địa chỉ RAM, hãy đặt file `.sym` của bản ROM tương ứng vào `data/pokeemerald.sym` và chạy `npm run parse:symbols` để sinh lại `data/emerald_ram_offsets.json`.
