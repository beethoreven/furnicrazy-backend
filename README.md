# furnicrazy-backend

傢俱瘋（furnicrazy）的遊戲伺服器：房間、對戰、聊天。

## 專案報告

伺服器決定所有結果。玩家只送出「想做什麼」，伺服器每秒計算 30 次，每秒把每位玩家看得到的東西送 15 次。

- **每位玩家收到的資料都不一樣。** 看不到的東西不送。看得到的傢俱用隨機代號，每位玩家各自一套，離開視線後就換新的，所以無法追蹤誰是玩家。
- **斷線可以接回。** 對戰中斷線的傢俱留在原地，其他人不會知道；60 秒沒回來就出局。
- **房間只存在記憶體。** 伺服器重開時，進行中的對戰會結束。
- **對戰輪流進行。** 房間可以隨便開。同時進行的對戰到達上限時，後面的房間排隊，輪到就自動開始。有人在等的時候，5 分鐘沒有任何操作的對戰會結束。

| 檔案 | 內容 |
|---|---|
| `src/server.ts` | 連線、房間代碼、流量限制；`/health` 回報版本和目前用的是哪一份數值 |
| `src/room.ts` | 等待室、開始與結束、聊天 |
| `src/match.ts` | 一場對戰 |
| `src/house.ts` | 檢查玩家自己的房子 |
| `src/numbers.ts` | 正式的傢俱數值，定期讀最新的一份；那一份有錯時，用它之前最後一份好的 |
| `src/projector.ts` | 每位玩家的代號，以及只送有變化的部分 |

## 架設 SOP

需要 Node.js 26。

```bash
npm ci
npm run dev
npm test
```

要同時修改 `furnicrazy-core` 時，把它放在旁邊的資料夾，執行 `npm install --no-save ../furnicrazy-core`。

| 環境變數 | 用途 | 預設 |
|---|---|---|
| `PORT` | 埠號 | `8080` |
| `ALLOWED_ORIGINS` | 可以連線的網頁，用逗號分開 | 本機的開發網址 |
| `MAX_MATCHES` | 最多同時幾場對戰 | `2` |
| `MAX_CONNECTIONS` | 最多幾條連線 | `100` |
| `NUMBERS_URL` | 最新的正式數值在哪裡。讀不到就用上一份 | 沒有設定，用套件裡的 |

部署到 Render：在 Render 新增 Blueprint，選這個 repo，會照 `render.yaml` 建立服務。`main` 的檢查通過後自動部署。

---

# furnicrazy-backend (English)

The game server of furnicrazy: rooms, matches, chat.

## Project Report

The server decides everything. Players only send what they want to do; the server computes 30 times a second and tells each player 15 times a second what that player can see.

- **Every player receives different data.** Nothing out of sight is sent. Furniture in sight has random ids of the viewer's own that change once it has left sight, so nobody can track who is a player.
- **A lost connection can be resumed.** The furniture stays where it is and nobody else is told; after 60 seconds it is out.
- **Rooms live in memory.** Restarting the server ends running matches.
- **Matches take turns.** Any number of rooms can be open. When as many matches as allowed are being played, further rooms wait in line and begin by themselves. A match in which nobody has done anything for 5 minutes ends when others wait.

| File | Contents |
|---|---|
| `src/server.ts` | Connections, room codes, rate limits; `/health` tells the version and which numbers are in use |
| `src/room.ts` | Lobby, start and end, chat |
| `src/match.ts` | One match |
| `src/house.ts` | Checking houses that players bring |
| `src/numbers.ts` | The published furniture numbers, read anew from time to time; if there is a mistake in them, the last good ones before |
| `src/projector.ts` | Ids per player, and sending only what changed |

## Setup Guide

Requires Node.js 26.

```bash
npm ci
npm run dev
npm test
```

To change `furnicrazy-core` at the same time, put it in the folder next to this one and run `npm install --no-save ../furnicrazy-core`.

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | Port | `8080` |
| `ALLOWED_ORIGINS` | Pages that may connect, separated by commas | local development addresses |
| `MAX_MATCHES` | Most matches at the same time | `2` |
| `MAX_CONNECTIONS` | Most connections | `100` |
| `NUMBERS_URL` | Where the newest published numbers are. If they cannot be read, the last ones stay | unset, those in the package |

To deploy on Render, add a Blueprint there and choose this repository; `render.yaml` describes the service. It deploys by itself once the checks on `main` pass.
