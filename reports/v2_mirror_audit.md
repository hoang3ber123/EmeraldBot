# Audit v2-mirror Report (games=60/mode, seed=20261219)

## 1. 6 Kèo Gương v2 vs v1 (n=60/chế độ, tổng 720 trận)
| Trainer | OPEN W/L/D | OPEN Win% | BLIND W/L/D | BLIND Win% | Gộp Win% | Loops | Avg Turns | Latency (avg/p99/max) |
|---|---|---|---|---|---|---|---|---|
| **Sidney** | 30/30/0 | **50.0%** | 36/24/0 | **60.0%** | **55.0%** | 0 | 19.3 | 4.24/26.23/35.92ms |
| **Phoebe** | 31/29/0 | **51.7%** | 25/35/0 | **41.7%** | **46.7%** | 0 | 11.3 | 4.82/28.57/30.17ms |
| **Glacia** | 29/31/0 | **48.3%** | 29/31/0 | **48.3%** | **48.3%** | 0 | 24.0 | 10.10/32.97/48.11ms |
| **Drake** | 26/34/0 | **43.3%** | 30/30/0 | **50.0%** | **46.7%** | 0 | 28.4 | 4.09/31.00/49.96ms |
| **Wallace** | 48/12/0 | **80.0%** | 25/35/0 | **41.7%** | **60.8%** | 0 | 38.2 | 9.84/47.81/49.02ms |
| **Steven** | 31/29/0 | **51.7%** | 35/25/0 | **58.3%** | **55.0%** | 0 | 24.5 | 10.64/40.43/48.53ms |
| **TOTAL** | 195/165/0 | **54.2%** | 180/180/0 | **50.0%** | **52.1%** | 0 | 24.3 | 7.74/39.24/49.96ms |

## 2. Lead được chọn (v1 vs v2)
| Trainer | OPEN (v1 Lead) | OPEN (v2 Lead) | BLIND (v1 Lead) | BLIND (v2 Lead) |
|---|---|---|---|---|
| **Sidney** | Shiftry | Crawdaunt | Absol | Absol |
| **Phoebe** | Sableye | Sableye | Banette | Banette |
| **Glacia** | Walrein | Walrein | Glalie | Glalie |
| **Drake** | Salamence | Salamence | Kingdra | Kingdra |
| **Wallace** | Milotic | Milotic | Tentacruel | Tentacruel |
| **Steven** | Skarmory | Skarmory | Skarmory | Skarmory |

## 3. Đối chiếu Sidney vs normal (n=60/chế độ, tổng 240 trận)
| Cặp AI | Mode | W/L/D | Win% | Loops | Avg Turns |
|---|---|---|---|---|---|
| v1 vs normal | OPEN | 53/7/0 | **88.3%** | 0 | 13.1 |
| v1 vs normal | BLIND | 52/8/0 | **86.7%** | 0 | 13.3 |
| v2 vs normal | OPEN | 44/16/0 | **73.3%** | 0 | 15.5 |
| v2 vs normal | BLIND | 53/7/0 | **88.3%** | 0 | 13.3 |

## 4. Tách biến trên Sidney BLIND & Glacia BLIND (n=60/cấu hình vs v1)
| Trainer | SMART_LEAD only | DEEP_SEARCH only | v2 (A+B) |
|---|---|---|---|
| **Sidney (BLIND)** | 51.7% (31-29) | 51.7% (31-29) | 60.0% (36-24) |
| **Glacia (BLIND)** | 46.7% (28-32) | 41.7% (25-35) | 48.3% (29-31) |

## 5. Log mổ lượt thực tế (v2 thua v1 ở Sidney/Glacia BLIND & v2 thắng v1 ở Drake/Steven OPEN)
### Sidney (BLIND) — v2 THUA v1
**Match #46** (turns=67, v2 Lead=Absol vs v1 Lead=Absol):
  [Turn 6] Cacturne(55%, none) vs Cacturne(100%, none) | depth=4 | v2=MOVE(Feint Attack) vs v1=MOVE(Cotton Spore)
    v2 Top5: MOVE(Feint Attack):11.7 | MOVE(Needle Arm):11.7 | MOVE(Cotton Spore):4.5 | MOVE(Leech Seed):-24.9 | SWITCH(Shiftry):-37.9
  [Turn 10] Shiftry(100%, none) vs Cacturne(13%, none) | depth=4 | v2=MOVE(Torment) vs v1=SWITCH(Crawdaunt)
    v2 Top5: MOVE(Torment):-6.8 | MOVE(Double Team):-6.8 | SWITCH(Crawdaunt):-11.1 | MOVE(Swagger):-13.1 | MOVE(Extrasensory):-13.1
  [Turn 11] Shiftry(84%, none) vs Cacturne(13%, none) | depth=4 | v2=MOVE(Torment) vs v1=SWITCH(Crawdaunt)
    v2 Top5: MOVE(Torment):-6.8 | MOVE(Double Team):-6.8 | SWITCH(Crawdaunt):-11.1 | MOVE(Swagger):-13.1 | MOVE(Extrasensory):-13.1

### Glacia (BLIND) — v2 THUA v1
### Drake (OPEN) — v2 THẮNG v1
### Steven (OPEN) — v2 THẮNG v1
**Match #14** (turns=23, v2 Lead=Skarmory vs v1 Lead=Skarmory):
  [Turn 12] Claydol(35%, none) vs Skarmory(100%, none) | depth=4 | v2=SWITCH(Aggron) vs v1=MOVE(Ancient Power)
    v2 Top5: SWITCH(Aggron):-10.5 | MOVE(Ancient Power):-11.9 | MOVE(Earthquake):-23.3 | MOVE(Reflect):-19.1 | MOVE(Light Screen):-19.1
