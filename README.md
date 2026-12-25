# furnicrazy-backend

傢俱瘋（furnicrazy）的遊戲伺服器：房間、對戰、聊天。

## 專案報告

伺服器決定所有結果。玩家只送出「想做什麼」，伺服器每秒計算 30 次，每秒把每位玩家看得到的東西送 15 次。

- **每位玩家收到的資料都不一樣。** 看不到的東西不送。看得到的傢俱用隨機代號，每位玩家各自一套，離開視線後就換新的，所以無法追蹤誰是玩家。
- **斷線可以接回。** 對戰中斷線的傢俱留在原地，其他人不會知道；60 秒沒回來就出局。按「離開」的人這一場不能再回來。
- **房間只存在記憶體。** 伺服器重開時，進行中的對戰會結束。
- **空位可以放電腦玩家。** 每個房間有 8 個位子，房主決定哪些空著、哪些放電腦，加入的人坐空位。真人都被打壞之後，電腦會繼續打到時間到或只剩一個；所有真人都離開房間時，對戰才直接結束。
- **傢俱後台要登入。** Google 只在登入時確認一次是誰，之後用伺服器自己簽的通行證，不保存任何帳號資料。沒有通行證，不能把調過的數值帶進房間。
- **對戰輪流進行。** 房間可以隨便開。同時進行的對戰到達上限時，後面的房間排隊，輪到就自動開始。有人在等的時候，5 分鐘沒有任何操作的對戰會結束，除非真人都出局了、還有人在看電腦打完。
- **用量都有上限。** 一天的流量用完時不開新的對戰，再多一成就請所有人離開，世界標準時間的隔天零點恢復。同一個來源的請求、連線和新房間都有次數上限，等待室的訊息也是。連線滿了時，在等待室閒置超過 10 分鐘的人先讓出位子。
- **玩家自己的房子只會拖慢自己。** 檔案先檢查大小和複雜度；對戰時一場能用的 CPU 有上限，超過就只有那一場變慢。

| 檔案 | 內容 |
|---|---|
| `src/server.ts` | 連線、房間代碼；`/health` 只回報伺服器正常，`/version` 給網頁比對版本，`/numbers` 回報目前用的是哪一份數值 |
| `src/sources.ts` | 同一個來源可以連幾條、問幾次、開幾間房 |
| `src/traffic.ts` | 今天送出了多少，從每條連線實際寫出去的量計算 |
| `src/line.ts` | 送訊息給一位玩家；對方不收、累積太多時切斷 |
| `src/unpack.ts` | 讀玩家送來的訊息，只認得一層的文字、數字、是或否 |
| `src/accounts.ts` | 檢查 Google 的登入、簽發和檢查通行證 |
| `src/turns.ts` | 對戰太多時，房間怎麼輪流 |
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
| `MAX_PER_ADDRESS` | 同一個來源位址最多幾條連線，IPv6 以 /64 為一個來源，同一個 /48 最多兩倍。前面的服務要用 `cf-connecting-ip` 告訴伺服器位址，沒有的話不限制 | `20` |
| `MAX_DAILY_MEGABYTES` | 一天送出多少 MB 之後不開新的對戰，再多一成就請所有人離開 | `300` |
| `NUMBERS_URL` | 最新的正式數值在哪裡。讀不到就用上一份 | 沒有設定，用套件裡的 |
| `GOOGLE_CLIENT_ID` | 傢俱後台在 Google 的用戶端編號，跟網頁用的是同一個 | 沒有設定，誰都不能登入 |
| `PERMITTED_USER` | 可以用傢俱後台的 Google 帳號，用逗號分開 | 沒有設定，誰都不能登入 |
| `SESSION_SECRET` | 簽通行證用的密鑰，至少 32 個字的亂數。換掉之後所有人都要重新登入 | 沒有設定，誰都不能登入 |

用戶端編號在 Google Cloud 的「Clients」建立，類型選網頁應用程式，「Authorized JavaScript origins」只填正式網站的網址。本機測試要另外建一個用戶端，填 `http://localhost` 和 `http://localhost:5173`；正式的用戶端不要加本機的網址。

部署到 Render：在 Render 新增 Blueprint，選這個 repo，會照 `render.yaml` 建立服務。`main` 的檢查通過後自動部署。

---

# furnicrazy-backend (English)

The game server of furnicrazy: rooms, matches, chat.

## Project Report

The server decides everything. Players only send what they want to do; the server computes 30 times a second and tells each player 15 times a second what that player can see.

- **Every player receives different data.** Nothing out of sight is sent. Furniture in sight has random ids of the viewer's own that change once it has left sight, so nobody can track who is a player.
- **A lost connection can be resumed.** The furniture stays where it is and nobody else is told; after 60 seconds it is out. Whoever leaves on purpose cannot come back into the same match.
- **Rooms live in memory.** Restarting the server ends running matches.
- **Computer players can take empty places.** A room has 8 slots; the host decides which stay empty and which get a computer, and whoever joins takes an empty one. When all people are out, the computers play on until the time is up or one is left; only when all people have left the room does the match end at once.
- **The back office takes a sign-in.** Google says once who somebody is; from then on a pass signed by this server counts, and nothing about any account is stored. Without a pass nobody can bring tuned numbers into a room.
- **Matches take turns.** Any number of rooms can be open. When as many matches as allowed are being played, further rooms wait in line and begin by themselves. A match in which nobody has done anything for 5 minutes ends when others wait, unless everybody is out and somebody still watches the computers.
- **Everything has a limit.** Once the traffic of a day is used up no more matches begin, and a tenth later everybody is asked to leave until midnight UTC. Requests, connections and new rooms are counted by where they come from, and only so much is heard in a lobby. When all connections are taken, whoever has done nothing in a lobby for 10 minutes makes room.
- **A house that a player brings slows down nobody else.** Its size and complexity are checked first, and a match in it may use only so much of the processor; beyond that this one match goes slower.

| File | Contents |
|---|---|
| `src/server.ts` | Connections, room codes; `/health` only says that the server is well, `/version` lets the page compare versions, and `/numbers` tells which numbers are in use |
| `src/sources.ts` | How many connections, requests and new rooms one source may have |
| `src/traffic.ts` | How much has been sent today, counted by what each connection has really written |
| `src/line.ts` | Sending to one player, and cutting off whoever lets too much of it wait |
| `src/unpack.ts` | Reading what players send: nothing but one row of text, numbers, yes and no |
| `src/accounts.ts` | Checking sign-ins with Google, giving and checking passes |
| `src/turns.ts` | How rooms take turns when there are too many matches |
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
| `MAX_PER_ADDRESS` | Most connections from one address. For IPv6 that is a /64, and a /48 may have twice as many. The service in front has to tell the address in `cf-connecting-ip`; without that there is no limit | `20` |
| `MAX_DAILY_MEGABYTES` | Megabytes sent in a day after which no more matches begin; a tenth later everybody is asked to leave | `300` |
| `NUMBERS_URL` | Where the newest published numbers are. If they cannot be read, the last ones stay | unset, those in the package |
| `GOOGLE_CLIENT_ID` | Client id of the back office at Google, the same as the page uses | unset, nobody can sign in |
| `PERMITTED_USER` | Google accounts that may use the back office, separated by commas | unset, nobody can sign in |
| `SESSION_SECRET` | Signs the passes; at least 32 random characters. Changing it signs everybody out | unset, nobody can sign in |

The client id is made under "Clients" in Google Cloud, as a web application whose only authorized JavaScript origin is the published site. For local tests make a second client with `http://localhost` and `http://localhost:5173`; do not add local addresses to the published one.

To deploy on Render, add a Blueprint there and choose this repository; `render.yaml` describes the service. It deploys by itself once the checks on `main` pass.
