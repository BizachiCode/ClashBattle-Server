# Clash Battle Server

Server-authoritative multiplayer backend for the **Clash Battle** Unity template: real-time 1v1 battles, matchmaking, accounts, progression, economy, clans, friends and in-app purchases.

Built with Node.js, TypeScript, [Colyseus](https://colyseus.io/) (real-time rooms), Express (REST API), TypeORM + MySQL (storage) and optional Redis (multi-process scaling).

If you only want to try the game, you don't need this server: the Unity project also runs fully offline (`BackendSettings` > `Offline`). Use this server when you want real accounts and online PvP.

---

## Contents

1. [What the server does](#1-what-the-server-does)
2. [Quick start (local)](#2-quick-start-local)
3. [Connect the Unity project](#3-connect-the-unity-project)
4. [Game data: from Unity to the server](#4-game-data-from-unity-to-the-server)
5. [Configuration (.env)](#5-configuration-env)
6. [Deploy to a server](#6-deploy-to-a-server)
7. [HTTPS / WSS for mobile](#7-https--wss-for-mobile)
8. [Scaling with Redis (optional)](#8-scaling-with-redis-optional)
9. [Project structure and extending](#9-project-structure-and-extending)
10. [REST API](#10-rest-api)
11. [Real-time rooms and messages](#11-real-time-rooms-and-messages)
12. [Admin tools](#12-admin-tools)
13. [In-app purchases](#13-in-app-purchases)
14. [Tests and npm scripts](#14-tests-and-npm-scripts)
15. [Troubleshooting](#15-troubleshooting)
16. [License](#16-license)

---

## 1. What the server does

The server runs the whole battle simulation. The Unity client only sends inputs (play this card on this cell) and draws what the server says happened, so players cannot cheat by changing their client.

**Features**

| Area | What you get |
|------|--------------|
| Battles | Authoritative 1v1 simulation at 20 ticks/s (configurable), A* pathfinding on the arena grid, troops, spells, buildings, abilities (dash, charge, death spawn, spirits...), king tower activation, overtime, bots when no opponent is found, reconnect after a crash or network drop |
| Accounts | Guest accounts bound to the device, email/password accounts, linking a guest to an email, JWT sessions, bans |
| Progression | Trophies and arenas, card collection and upgrades, decks, chest slots, lootboxes, battle pass, trophy road, victory gold |
| Economy | Shop with daily rotation, receipt validation for Google Play, App Store and Stripe |
| Social | Clans (chat, card donations, join requests, roles), clan war, friends list with online status, friendly battles, leaderboards, emotes |
| History | Match history and battle replays |
| Operations | Web dashboard, GM panel, telemetry, Prometheus metrics, health probes, rate limits, graceful shutdown |

**How the pieces fit**

```
  Unity Editor                                   Unity game (players)
       |                                                |
       | Export game data (units, arenas, shop...)      | REST (login, decks, shop...)
       v                                                | WebSocket (battles, live updates)
  +--------------------------------------------------------------+
  |                     Clash Battle Server                      |
  |                                                              |
  |  Data/*.json      game rules exported from Unity             |
  |  REST API         auth, progression, shop, clans, friends    |
  |  Colyseus rooms   presence (live updates), battle, clan chat |
  |  MySQL            accounts, progress, clans, matches         |
  +--------------------------------------------------------------+
```

1. You design units, arenas, shop offers, lootboxes and game rules as **ScriptableObjects** in Unity.
2. Unity **exports** them as JSON and uploads them to the server (`Data/` folder).
3. The server **loads** that data into memory and uses it for every rule: unit stats, prices, rewards, map grids.
4. Players log in through the **REST API** and stay connected to the **presence room**, which pushes changes (currency, cards, friend requests) as they happen.
5. **Battles** run in Colyseus battle rooms. The server simulates movement and combat and streams compact state updates to both players.

You never have to edit the JSON files on the server by hand: every game rule, limit, reward and real-money product comes from a Unity ScriptableObject. Only environment settings (ports, database, secrets, Redis, tick rates, rate limits, anti-spam guards, session lifetimes) live in `.env`.

---

## 2. Quick start (local)

This gets the server running on your own PC. The steps use Windows and XAMPP, but any MySQL or MariaDB install works the same way.

**Requirements**

| Software | Version | Notes |
|----------|---------|-------|
| [Node.js](https://nodejs.org/) | 20.9 or newer (22 LTS recommended) | Includes `npm` |
| MySQL or MariaDB | MySQL 5.7+ / MariaDB 10.3+ | [XAMPP](https://www.apachefriends.org/) is the easiest option on Windows |
| Redis | Not needed | Only for running several server processes, see [section 8](#8-scaling-with-redis-optional) |

**Steps**

1. Install Node.js and XAMPP. Open the XAMPP Control Panel and start **MySQL** (and **Apache**, which phpMyAdmin needs).

2. Create an empty database. In phpMyAdmin (http://127.0.0.1/phpmyadmin), open the SQL tab and run:

   ```sql
   CREATE DATABASE clash_backend CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   ```

   You don't need to create any table. The server creates and updates them on start.

3. Open a terminal in the server folder and install the dependencies:

   ```bash
   npm install
   ```

4. Create your environment file from the template:

   ```bash
   copy .env.example .env.development     # Windows
   cp .env.example .env.development       # macOS / Linux
   ```

   Open `.env.development` and check the database settings. With a default XAMPP install (user `root`, no password) the template works as it is:

   ```env
   MYSQL_HOST=127.0.0.1
   MYSQL_PORT=3306
   MYSQL_USERNAME=root
   MYSQL_PASSWORD=
   MYSQL_DATABASE=clash_backend
   ```

   Also pick your own `ADMIN_API_KEY`. You will paste the same value into Unity in the next section.

5. Start the server:

   ```bash
   npm start
   ```

   When you see `REALTIME SERVER READY` in the terminal, the server is listening on port `2567`. Open http://127.0.0.1:2567/health in a browser: it should answer `{"status":"ok", ...}`.

> `npm start` runs the server in watch mode: saving any file under `server/` restarts it. A restart ends the battles that are running, so avoid editing server code while you play-test a match.

---

## 3. Connect the Unity project

1. In Unity, select `Assets/ClashBattle/Res/GameData/Settings/BackendSettings.asset` and set:

   | Field | Value |
   |-------|-------|
   | Option | `WebSocketSql` |
   | Server Url | `ws://127.0.0.1:2567` |
   | Admin Http Base | `http://127.0.0.1:2567` |
   | Admin Api Key | the same value as `ADMIN_API_KEY` in your `.env.development` |

   `Server Url` is used for both the WebSocket rooms and the REST calls. Prefer `127.0.0.1` over `localhost`: on some systems `localhost` resolves to the IPv6 address first.

2. Send the game data to the server once (see the next section): open the **Login** scene and run **Tools > Clash Battle > Export > Export All (Server Bundle)**.

3. Press Play in the Login scene. You can play as a guest or register an account.

**Testing on a phone in your local network**

- Use your PC's local IP in `Server Url` (for example `ws://192.168.0.10:2567`; run `ipconfig` on Windows to find it) and allow port `2567` in the Windows firewall.
- Plain `ws://` and `http://` only work on devices while the Unity Player Setting **Allow downloads over HTTP** is enabled. For published builds use a domain with HTTPS, see [section 7](#7-https--wss-for-mobile).

---

## 4. Game data: from Unity to the server

The server reads its game rules from JSON files in `Data/`. These files are generated by the Unity project, so the ScriptableObjects in Unity stay the single place where you balance the game.

**Export everything (recommended)**

1. Open the **Login** scene (it holds the `GameInstance` that references all the data).
2. Run **Tools > Clash Battle > Export > Export All (Server Bundle)**.

The exporter builds every JSON file, saves a copy in `Exports/GameConfig/` inside your Unity project, zips them and uploads the zip to `POST /admin/export` with your admin key. The server validates each file, writes it to `Data/` and reloads the data right away, without a restart. Map grids are built from the arena scenes listed in Build Settings, so the exporter opens those scenes for a moment.

The other items in **Tools > Clash Battle > Export** (the ones ending in "(Local)") only save one JSON file into `Exports/GameConfig/`. Those files are written as UTF-8 with a byte order mark, which the server cannot parse when a file is copied into `Data/` by hand (the `/admin/export` upload strips it). Prefer Export All; to copy a file by hand, re-save it as UTF-8 without BOM and restart the server.

**What is exported**

| File | Comes from (Unity) |
|------|--------------------|
| `units.json` | The unit list on `GameInstance` (`UnitData` assets: stats, abilities, buildings) |
| `maps_grid.json` | The placement grids of the arena scenes in Build Settings |
| `arenas.json` | `ArenaData` assets (trophy ranges, rewards) |
| `gameplay_settings.json` | `GameplaySettings` and the game modes (match length, elixir, towers, bots) |
| `game_config.json` | `AccountSettings` (starting cards and deck, deck count `maxDecks`, password and nickname rules) and `ProgressSettings` |
| `currencies.json` | Currency data (gold, gems) |
| `shop.json` | `ShopData` (offers, daily rotation) |
| `lootboxes.json` | Lootbox data (chests and their reward tables) |
| `bots.json` | `BattleBotDatabase` (bot names, decks and levels) |
| `matchmaking_settings.json` | `MatchmakingSettings` |
| `battle_pass_settings.json` | `BattlePassSettings` |
| `chest_slot_settings.json` | `ChestSlotSettings` |
| `trophy_road_settings.json` | `TrophyRoadSettings` |
| `victory_gold_settings.json` | `VictoryGoldSettings` |
| `clan_settings.json` | `ClanSettings` |
| `clan_war_settings.json` | `ClanWarSettings` |
| `emoji_settings.json` | `EmojiSettings` |
| `friend_settings.json` | `FriendSettings` (friend limit, friendly challenge time) |
| `iap_products.json` | `IAPProductSettings` (real-money products: every `ShopData` currency pack priced in RealMoney plus the bundles listed in the asset) |

Every settings store on the server merges the file over the same defaults as the ScriptableObject script, key by key, so a missing file or a missing key behaves like a freshly created asset (never an empty or `NaN` value).

The settings assets live in `Assets/ClashBattle/Res/GameData/Settings/`.

---

## 5. Configuration (.env)

**How the files are loaded.** On start the server reads `.env` (if present) and then `.env.<NODE_ENV>`, so `.env.development` on your PC and `.env.production` on the live server. `NODE_ENV` defaults to `development`. A variable that is already set in the shell (or by PM2, Docker, systemd...) always wins over the files.

`.env.example` lists every variable with working development values. The ones you are most likely to change:

**Core**

| Variable | Default | Description |
|----------|---------|-------------|
| `NODE_ENV` | `development` | `development` or `production` |
| `PORT` | `2567` | HTTP and WebSocket port |
| `TRUST_PROXY` | on in dev, off in prod | Set `1` when the server runs behind Nginx or another reverse proxy, so rate limits see the real client IP. Behind Cloudflare the proxy must also pass the real IP (see section 7) |
| `CORS_ORIGIN` | (empty) | Allowed browser origin in production, for WebGL builds (development accepts any origin) |

**Database**

| Variable | Default | Description |
|----------|---------|-------------|
| `MYSQL_HOST` / `MYSQL_PORT` | `localhost` / `3306` | Database address |
| `MYSQL_USERNAME` / `MYSQL_PASSWORD` | `root` / (empty) | Database login |
| `MYSQL_DATABASE` | `clash_backend` | Database name (create it first) |
| `DB_SYNCHRONIZE` | `1` | Create and update the tables from the entities in `server/entities/` on every start |
| `DB_LOGGING` | `0` | Print every SQL query |
| `DB_CONNECTION_LIMIT` | `20` | Connection pool size |

**Security**

| Variable | Default | Description |
|----------|---------|-------------|
| `JWT_SECRET` | placeholder | Signs player sessions. In production: at least 32 characters, not a placeholder |
| `JWT_ACCESS_TOKEN_TTL_SECONDS` | `172800` (48 h) | Lifetime of the access token sent with every request |
| `JWT_REFRESH_TOKEN_TTL_DAYS` | `60` | Lifetime of the refresh token the client keeps for auto-login (`POST /auth/refresh`); the password is never stored on the device |
| `ADMIN_API_KEY` | placeholder | Protects `/admin/*` and the Unity data upload. In production: at least 32 characters, not a placeholder |
| `ADMIN_BUNDLE_MAX_BYTES` | `5242880` | Max size of an uploaded data bundle |
| `RATE_LIMIT_*` | see `.env.example` | Requests per minute per client, per route group (`RATE_LIMIT_MATCHMAKING_MAX` limits queue join/cancel) |

In production the server **refuses to start** if `JWT_SECRET` or `ADMIN_API_KEY` is too short or looks like a placeholder. Generate strong values with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**Development helpers.** These are **on by default in development and off in production** when left empty. Set them all to `0` on a public server.

| Variable | What it enables |
|----------|-----------------|
| `ENABLE_MONITOR` | Colyseus monitor at `/monitor` (needs `MONITOR_TOKEN` in production) |
| `ENABLE_DEBUG_ROUTES` | `/debug/*` tools (needs `DEBUG_ROUTES_TOKEN` in production) |
| `ENABLE_UNSAFE_DEV_ROUTES` | Test routes such as granting card copies or opening test lootboxes |
| `ENABLE_PUBLIC_CONFIG_ROUTES` | Read-only `/shop/config` and `/lootboxes/config` |
| `ALLOW_CLIENT_BATTLE_RESULT_ROUTE` | Lets a client report battle results (offline-style testing) |
| `ALLOW_ADMIN_KEY_IN_BODY` | Accepts the admin key inside the request body instead of only the `x-admin-key` header |
| `MONITOR_ALLOW_QUERY_TOKEN` / `DEBUG_ALLOW_QUERY_TOKEN` | Accept those tokens in the URL (`?token=`) |

**Battle infrastructure**

| Variable | Default | Description |
|----------|---------|-------------|
| `BATTLE_TICK_RATE` | `20` | Simulation steps per second (10 to 60) |
| `BATTLE_NET_TICK_RATE` | `20` | State updates sent per second (5 up to the tick rate) |
| `BATTLE_SEAT_RESERVATION_SECONDS` | `45` | Time a matched player has to join the battle room |
| `BATTLE_FORCE_START_SECONDS` | `30` | Starts the match if the opponent never finishes loading |
| `BATTLE_PLAYCARD_*` | see `.env.example` | Anti-spam limits for card plays |

Gameplay balance (match length, elixir, tower stats, bot behaviour, targeting bands, unit movement and lane bias) is **not** in `.env`: it comes from Unity's `GameplaySettings` through `gameplay_settings.json`. The former `BATTLE_MOVE_CARRY_CAP`, `BATTLE_MAX_SPEND_PER_TICK`, `BATTLE_LANE_WEIGHT`, `BATTLE_LANE_PENALTY_CAP`, `BATTLE_MAX_TRANSITIONS_PER_TICK` and `BATTLE_MAX_WALKABLE_SEARCH_RADIUS` variables are now the `GameplaySettings > Movement` fields and are ignored if still present in an old `.env`.

**Scaling** (see [section 8](#8-scaling-with-redis-optional))

| Variable | Default | Description |
|----------|---------|-------------|
| `ENABLE_REDIS_MATCHMAKER` | `0` | `1` = use Redis so several server processes share rooms and matchmaking |
| `REDIS_URL` or `REDIS_HOST` / `REDIS_PORT` | `127.0.0.1` / `6379` | Redis address (`REDIS_URL` wins when set) |
| `REDIS_USERNAME` / `REDIS_PASSWORD` / `REDIS_DB` / `REDIS_TLS` | (empty) / (empty) / `0` / `0` | Redis login, database index and TLS |
| `SERVER_REGION` | `local` | Region tag of this process |
| `SERVER_NODE_ROLE` | `all` | `all`, `gateway` or `battle` |
| `SERVER_PUBLIC_ADDRESS` | (empty) | Public address of this process when players connect to it directly |

---

## 6. Deploy to a server

A small Linux VPS (1 CPU, 1 GB of RAM) is enough to launch; measure your real capacity with the bot stress test in [section 12](#12-admin-tools). The steps below use Ubuntu.

**1. Install Node.js and MySQL**

```bash
sudo apt update
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs mysql-server
sudo mysql_secure_installation
```

**2. Create the database and a dedicated user**

```bash
sudo mysql
```

```sql
CREATE DATABASE clash_backend CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'clash_user'@'localhost' IDENTIFIED BY 'a_strong_password';
GRANT ALL PRIVILEGES ON clash_backend.* TO 'clash_user'@'localhost';
FLUSH PRIVILEGES;
```

**3. Upload and build the server**

Copy the server folder to the VPS (for example `/opt/clash-server`), without `node_modules` and `build`. Then:

```bash
cd /opt/clash-server
npm ci
npm run build
```

`npm run build` compiles TypeScript into `build/`. It needs the dev dependencies, so install with `npm ci` (not `npm install --production`). Keep the `Data/` folder next to `build/`: the server reads the game data from there.

**4. Create `.env.production`**

```bash
cp .env.example .env.production
nano .env.production
```

Change at least:

```env
NODE_ENV=production
TRUST_PROXY=1

MYSQL_HOST=127.0.0.1
MYSQL_USERNAME=clash_user
MYSQL_PASSWORD=a_strong_password
MYSQL_DATABASE=clash_backend

JWT_SECRET=<64 random hex characters>
ADMIN_API_KEY=<64 random hex characters>

ENABLE_MONITOR=0
ENABLE_DEBUG_ROUTES=0
ENABLE_UNSAFE_DEV_ROUTES=0
ENABLE_PUBLIC_CONFIG_ROUTES=0
ALLOW_CLIENT_BATTLE_RESULT_ROUTE=0
ALLOW_ADMIN_KEY_IN_BODY=0
MONITOR_ALLOW_QUERY_TOKEN=0
DEBUG_ALLOW_QUERY_TOKEN=0
```

**5. Run it with PM2**

`NODE_ENV=production` must be set on the process itself. The server picks its `.env` file from `NODE_ENV`, so without it the server would load `.env.development`.

```bash
sudo npm install -g pm2
NODE_ENV=production pm2 start build/index.js --name clash-server
pm2 save
pm2 startup          # run the command it prints, so the server starts after a reboot
pm2 logs clash-server
```

`ecosystem.config.ts` is a PM2 file that starts one process per CPU core on consecutive ports (2567, 2568...). Only use it together with Redis ([section 8](#8-scaling-with-redis-optional)) and a load balancer; for a single machine the command above is all you need.

**6. Put HTTPS in front of it** ([section 7](#7-https--wss-for-mobile)) and point Unity to it:

| BackendSettings field | Value |
|-----------------------|-------|
| Server Url | `wss://your-domain.com` |
| Admin Http Base | `https://your-domain.com` |
| Admin Api Key | your production `ADMIN_API_KEY` (Editor only, never shipped in builds you don't control) |

Then run **Export All (Server Bundle)** again so the live server gets your game data.

**Updating the server**

```bash
sudo mysqldump clash_backend > backup_$(date +%F).sql
# replace the server files (keep .env.production and Data/)
npm ci
npm run build
pm2 restart clash-server
```

With `DB_SYNCHRONIZE=1` the tables follow the entities in `server/entities/` automatically, so there are no migrations to run. That also means a renamed or removed entity column is dropped with its data, so **always back up the database before deploying entity changes**.

**Windows Server**

Run the server as a Windows service with [NSSM](https://nssm.cc/):

```cmd
nssm install ClashBattleServer "C:\Program Files\nodejs\node.exe"
nssm set ClashBattleServer AppDirectory "C:\clash-server"
nssm set ClashBattleServer AppParameters "build\index.js"
nssm set ClashBattleServer AppEnvironmentExtra NODE_ENV=production
nssm start ClashBattleServer
```

**Production checklist**

- [ ] `NODE_ENV=production` on the process
- [ ] Strong `JWT_SECRET` and `ADMIN_API_KEY` (the server refuses placeholders)
- [ ] All development helpers set to `0`
- [ ] `TRUST_PROXY=1` behind Nginx, plus the Cloudflare real IP file if the domain uses the Cloudflare proxy (section 7)
- [ ] Only ports 80 and 443 open to the internet; port 2567 reachable only through the proxy
- [ ] `/metrics` and `/admin` blocked or restricted at the proxy (see the Nginx example)
- [ ] Daily database backups
- [ ] Game data exported to the live server

---

## 7. HTTPS / WSS for mobile

iOS and Android builds need secure connections (`https://` and `wss://`). Put the server behind Nginx with a free Let's Encrypt certificate.

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
```

`/etc/nginx/sites-available/clash-server`:

```nginx
server {
    listen 80;
    server_name your-domain.com;

    # Internal endpoints: keep them off the public internet.
    location /metrics { deny all; }
    location /admin   { allow 203.0.113.10; deny all; }   # your own IP

    location / {
        proxy_pass http://127.0.0.1:2567;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 86400s;
        proxy_send_timeout 86400s;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/clash-server /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d your-domain.com
```

Certbot adds the HTTPS block and renews the certificate automatically. In Unity use `wss://your-domain.com` and `https://your-domain.com`.

If you restrict `/admin` to your IP, run the Unity data export from that IP (or allow it temporarily).

**Cloudflare instead of Certbot:** add the domain to Cloudflare, point the DNS record to your server with the proxy on, set SSL/TLS to **Full (strict)** and keep Nginx as above. WebSockets are enabled by default on Cloudflare.

**Behind Cloudflare, pass the real player IP.** With the Cloudflare proxy on, every request reaches Nginx from a Cloudflare address. Without the file below the server sees that address as the player's IP: all players behind the same Cloudflare data center share the per-IP rate limits (`429 Too Many Requests` at login or matchmaking), and the `/admin` allow rule never matches your IP. Create `/etc/nginx/conf.d/cloudflare-real-ip.conf` (current ranges: https://www.cloudflare.com/ips/):

```nginx
# Cloudflare ranges: https://www.cloudflare.com/ips/
set_real_ip_from 173.245.48.0/20;
set_real_ip_from 103.21.244.0/22;
set_real_ip_from 103.22.200.0/22;
set_real_ip_from 103.31.4.0/22;
set_real_ip_from 141.101.64.0/18;
set_real_ip_from 108.162.192.0/18;
set_real_ip_from 190.93.240.0/20;
set_real_ip_from 188.114.96.0/20;
set_real_ip_from 197.234.240.0/22;
set_real_ip_from 198.41.128.0/17;
set_real_ip_from 162.158.0.0/15;
set_real_ip_from 104.16.0.0/13;
set_real_ip_from 104.24.0.0/14;
set_real_ip_from 172.64.0.0/13;
set_real_ip_from 131.0.72.0/22;
set_real_ip_from 2400:cb00::/32;
set_real_ip_from 2606:4700::/32;
set_real_ip_from 2803:f800::/32;
set_real_ip_from 2405:b500::/32;
set_real_ip_from 2405:8100::/32;
set_real_ip_from 2a06:98c0::/29;
set_real_ip_from 2c0f:f248::/32;

real_ip_header CF-Connecting-IP;
```

Reload Nginx and keep `TRUST_PROXY=1`: Nginx now forwards the real IP and the server trusts that one hop. `sudo tail -f /var/log/nginx/access.log` should show your own IP, not a Cloudflare one. For extra safety allow ports 80 and 443 only from the Cloudflare ranges in the firewall.

Caddy users: set the global option `servers { trusted_proxies static <Cloudflare ranges>  client_ip_headers CF-Connecting-IP }` and add `header_up X-Forwarded-For {client_ip}` inside `reverse_proxy`.

Players on the same network (office, school, playtest event) still share one public IP. For a playtest with many people on one network, raise `RATE_LIMIT_GLOBAL_MAX`, `RATE_LIMIT_AUTH_MAX` and `RATE_LIMIT_MATCHMAKING_MAX` and restart the server.

---

## 8. Scaling with Redis (optional)

One process handles a good number of simultaneous battles (use the bot stress test in [section 12](#12-admin-tools) to measure your machine). When you need more, run several processes, on one machine or many, and connect them through Redis:

- `ENABLE_REDIS_MATCHMAKER=1` turns on Redis for Colyseus presence and room lookup, the shared Redis client and the rate-limit store.
- Every process must use the same Redis and the same MySQL database.

**Node roles**

| `SERVER_NODE_ROLE` | Purpose |
|--------------------|---------|
| `all` | REST API, matchmaking and battles in one process (default) |
| `gateway` | REST API and matchmaking; battle rooms are created on battle nodes |
| `battle` | Runs battle rooms only |

**Regions.** Tag each machine with `SERVER_REGION` (for example `us-east`, `eu-west`). Battle rooms are placed on the least busy process in the region the client asks for (`preferredRegion`), falling back to any region.

**Local cluster test** (needs Redis running on your PC; on Windows use [Memurai](https://www.memurai.com/) or Redis under WSL):

```bash
# Windows (cmd)
set LOCAL_CLUSTER_GATEWAY_WORKERS=1
set LOCAL_CLUSTER_BATTLE_WORKERS=3
npm run start:cluster

# macOS / Linux
LOCAL_CLUSTER_GATEWAY_WORKERS=1 LOCAL_CLUSTER_BATTLE_WORKERS=3 npm run start:cluster
```

The gateway listens on `2567` and battle workers on `2568`, `2569`, and so on. Unity keeps connecting to `127.0.0.1:2567`.

---

## 9. Project structure and extending

```
server/
├── index.ts                  Entry point (startup, graceful shutdown)
├── app.config.ts             Colyseus + Express setup, room registration
├── config.ts                 Environment variables (validated with zod)
├── database.ts               TypeORM data source
├── entities/                 Database tables (User, PlayerProgress, Clan, Friendship...)
├── rooms/
│   ├── PresenceRoom.ts       Always-on player connection: live updates, reconnect, ban kick
│   ├── BattleRoom.ts         One battle (+ BattleRoom/ helpers: play card, feedback, settlement)
│   ├── ClanRoom.ts           Clan chat and donations in real time
│   └── Schema/               Colyseus state sent to clients
├── routes/                   REST endpoints (Auth, Player, Deck, Shop, Clan, Friend...) and Admin/
├── modules/
│   ├── BattleSimulation/
│   │   ├── BattleSimulation.ts        Main simulation loop (wires the systems below)
│   │   ├── UnitMovementSimulator.ts   Pathfinding, occupancy, movement
│   │   ├── Abilities/                 Dash, charge, death spawn, spirits, summon, status effects
│   │   ├── Buildings/                 Building targeting, inferno ramp, hidden (Tesla), lifetime, elixir collector
│   │   ├── Combat/                    Splash damage, hit feedback, tower target lock
│   │   ├── Targeting/                 Target retention, chase leash, structure commitment
│   │   ├── Towers/                    King tower activation, crown rules
│   │   ├── Navigation/                Melee approach, lane objectives
│   │   └── Session/BattleSession.ts   Match lifecycle, elixir, overtime, results
│   ├── Services/             Business logic (auth, matchmaking, shop, clans, friends, battle pass...)
│   ├── Store/                Loaders for the Data/*.json files (DataStore facade)
│   ├── IAP/                  Google Play, App Store and Stripe receipt validation
│   ├── Replay/               Replay recording and retention
│   └── ...                   Factories, DTOs, telemetry, metrics, logger, lifecycle
└── debug/                    Grid visualizer, lane validator, cluster bootstrap, bot stress runner

Data/                         Game data exported from Unity (including iap_products.json)
test/                         Mocha tests
```

**Where to change things**

| I want to... | Where |
|--------------|-------|
| Add or balance a card | Unity `UnitData`, then export |
| Change prices, rewards, arenas, battle pass | The matching Unity asset, then export |
| Add a new ability type | A new system in `modules/BattleSimulation/Abilities/`, registered in `AbilityRegistry`; the Unity config goes in `UnitData.abilities`. The offline simulator in Unity has a mirror of each system under `Offline/Abilities/` |
| Change targeting rules | `modules/BattleSimulation/Targeting/` and `canUnitHitCandidate` in `BattleSimulation.ts` |
| Change how a match is won | `BattleSession.ts` and `Towers/` (crowns, king tower) |
| Add a game mode | Unity game modes in `GameplaySettings`, then `BattleSession.resolveModeRules` for custom logic |
| Add a new setting read by the server | A ScriptableObject + exporter in Unity (`Export Data/Editor/Logic/`), a store in `modules/Store/` |
| Add a database column | The entity in `server/entities/` (created on the next start) |

Keep each new mechanic in its own file inside those folders instead of growing `BattleSimulation.ts`. When you add a field to a Colyseus schema in `rooms/Schema/`, **append it at the end** and add it in the same position to the C# schema in Unity (`Core/DataHandler/Backend/Logic/Websocket/Schemas/`): fields are decoded by index.

---

## 10. REST API

All routes return JSON. Routes under `/player`, `/matchmaking`, `/clan`, `/clanwar`, `/progression`, `/friends` and `/friendly` need an `Authorization: Bearer <token>` header with the token from login. The Unity client already wraps every call; this list is for reference and for your own tools.

**Auth**

| Method | Route | Description |
|--------|-------|-------------|
| POST | `/auth/guest` | Login as guest (same device id = same account) |
| POST | `/auth/register` | Create an email/password account (password rules from `AccountSettings`) |
| POST | `/auth/login` | Login with email and password |
| POST | `/auth/link-email` | Turn the current guest into an email account, keeping progress |
| GET | `/auth/bootstrap` | Everything the client needs after login (profile, cards, decks, progress) |
| POST | `/auth/refresh` | Body `{ refreshToken }`: new access + refresh token and the bootstrap payload (auto-login) |

**Player, cards and decks**

| Method | Route | Description |
|--------|-------|-------------|
| POST | `/player/profile/change-nickname` | Rename |
| GET | `/player/progress` | Trophies, level, wins |
| GET | `/player/units` | Owned cards |
| POST | `/player/units/upgrade` | Upgrade a card with copies and gold |
| GET | `/player/decks` | All decks |
| POST | `/player/decks/add-card` · `remove-card` · `replace` · `reorder` · `rename` · `select` | Deck editing |
| GET / POST | `/player/emojis/loadout` · `/equip` · `/unequip` · `/set` | Battle emote loadout |
| GET | `/player/match-history` | Recent matches |
| GET | `/player/replays` · `/player/replays/:matchId` | Replay list and replay data |

**Progression and economy**

| Method | Route | Description |
|--------|-------|-------------|
| GET | `/player/battle-pass` | Battle pass state |
| POST | `/player/battle-pass/unlock-premium` · `/claim-tier` | Buy premium pass, claim a tier |
| GET / POST | `/player/trophy-road` · `/player/trophy-road/claim` | Trophy road |
| GET / POST | `/player/chest-slots` · `/player/chest-slots/open` | Chest slots |
| GET | `/player/victory-gold` | Victory gold state |
| GET | `/progression/battle-pass` · `chest-slots` · `trophy-road` · `victory-gold` | Read-only views of the same systems |
| GET | `/player/shop/daily` | Today's shop rotation |
| POST | `/player/shop/purchase` | Buy a shop offer with gold or gems |
| POST | `/player/iap/validate` | Validate a real-money purchase and grant it |

**Matchmaking and leaderboards**

| Method | Route | Description |
|--------|-------|-------------|
| POST | `/matchmaking/enqueue` | Join the queue |
| GET | `/matchmaking/status` | Queue state, found match, or a match still in progress (used to rejoin) |
| POST | `/matchmaking/cancel` | Leave the queue |
| GET | `/matchmaking/match/:matchId` | Match details |
| GET | `/leaderboard/players` · `/leaderboard/clans` | Global rankings |

**Clans and clan war**

| Method | Route | Description |
|--------|-------|-------------|
| POST | `/clan/create` · `/clan/join` · `/clan/leave` | Membership |
| GET | `/clan/my` · `/clan/search` · `/clan/info/:tag` | Clan data and search |
| POST | `/clan/kick` · `promote` · `demote` · `transfer-leadership` · `update-settings` | Management |
| GET / POST | `/clan/join-requests` · `/clan/join-request/accept` · `/reject` | Invite-only clans |
| GET | `/clan/chat/history` | Chat history (live chat goes through the `clan` room) |
| POST | `/clan/donation/request` · `/clan/donation/donate` | Card requests and donations |
| GET | `/clan/donations/pending` · `/clan/leaderboard` | Open requests, clan ranking |
| GET / POST | `/clanwar/state` · `/clanwar/battle/start` · `/clanwar/log` · `/clanwar/leaderboard` | Clan war |

**Friends and friendly battles**

Rate limited per account (60 reads and 20 actions per minute). Live updates arrive as `social_event` messages on the presence room.

| Method | Route | Description |
|--------|-------|-------------|
| GET | `/friends/list` | Friends with clan, trophies and status (online, in battle, offline) |
| GET | `/friends/requests` · `/friends/blocked` | Pending requests (both directions), block list |
| GET | `/friends/search?q=` | Name prefix (2+ characters) or exact player tag |
| POST | `/friends/request` | Send a request (accepted at once if they already asked you) |
| POST | `/friends/request/accept` · `/reject` · `/cancel` | Answer or withdraw a request |
| POST | `/friends/remove` · `/friends/block` · `/friends/unblock` | Manage a player |
| POST | `/friendly/challenge` | Challenge a friend or clanmate (one open challenge at a time) |
| GET | `/friendly/challenges` | Open and recently accepted challenges |
| POST | `/friendly/accept` · `/decline` · `/cancel` | Answer or withdraw a challenge |
| GET | `/friendly/match?challengeId=` | The match of an accepted challenge (challenger side) |

Friendly battles use the `friendly_1v1` mode: the normal battle room, no queue and no progression (no trophies, chests, pass points, gold or clan score). They still appear in match history and replays.

**Telemetry and health (public)**

| Method | Route | Description |
|--------|-------|-------------|
| POST | `/telemetry/event` · `/telemetry/crash` | Client events and crash reports |
| GET | `/health` · `/health/liveness` | Process is up |
| GET | `/health/readiness` | Database (and Redis) reachable, `503` if not |
| GET | `/metrics` | Prometheus metrics (block it at your proxy) |

**Development only** (see [section 5](#5-configuration-env)): `/shop/config`, `/lootboxes/config`, `/player/units/add-copies`, `/player/units/set-level`, `/player/lootboxes/test-open`, `/player/progress/battle-result`, `/debug/grid`.

Admin routes are listed in [section 12](#12-admin-tools).

---

## 11. Real-time rooms and messages

| Room | Joined when | Purpose |
|------|-------------|---------|
| `presence` | Right after login, for the whole session | Pushes currency, card, profile and trophy changes, social events (friend requests, challenges), ban kicks. Reconnects on its own |
| `battle` | A match is found | The battle itself (filtered by `matchId` and `region`) |
| `clan` | The player opens their clan | Live chat and donation updates |
| `lobby` | Not used by the Unity client | Authenticated lobby room you can build your own features on |

**Battle room: client to server**

| Message | Payload | Description |
|---------|---------|-------------|
| `client_ready` | | The arena finished loading |
| `play_card` | `{ cardIndex, cellX, cellY }` | Play the card at that hand index on a grid cell |
| `battle_emote` | `{ emojiId }` | Send an emote |

**Battle room: server to client**

| Message | Description |
|---------|-------------|
| `play_card_accepted` / `play_card_rejected` | Answer to a card play (rejections carry a reason such as `NOT_ENOUGH_ELIXIR` or `PLACEMENT_NOT_ALLOWED`) |
| `spell_cast` | A spell was cast (for its visual effect) |
| `combat_hits` / `unit_died` | Hits and deaths, so the client can time damage numbers and death effects |
| `ability_event` | Ability moments (dash, charge, death spawn, spirit jump...) |
| `battle_emote` | An emote from either player |
| `battle_pass_awarded` / `victory_gold_awarded` | Rewards after the match |

**Battle state.** The room state holds the match clock, `players` (elixir, hand, crowns), `units` and `towers`. Colyseus only sends the fields that changed each network tick. `winnerTeam` is `-1` while the match runs, `0` for a draw and `1` or `2` for the winner.

**Reconnection**

- **Battle:** if a player crashes or loses the connection, their seat is kept for 2 minutes. When the player presses Battle again, the matchmaking screen asks `/matchmaking/status` before queueing, sees the match in progress and joins it again. (The client also has an `ActiveMatchReconnector` component that does this check right at start, but it is not placed in the demo scenes.)
- **Presence:** the client reconnects with exponential back-off using its reconnection token. Anything that changed meanwhile (currency, cards, trophies) is pushed again.

**Sessions.** Every auth answer carries a short-lived access `token` and a long-lived `refreshToken`. The client stores only the refresh token (never the password) and auto-logs in with `POST /auth/refresh`. Linking an email to a guest invalidates the refresh tokens issued before it.

**Guest accounts.** The client creates a device id on the first guest login and sends it on every later `/auth/guest` call, so restarts and expired tokens keep the same account. Only an explicit logout creates a new guest.

**Bans.** A ban from the GM panel closes the player's live connection with code `4010`. The client shows the ban screen with the reason and end date and does not try to reconnect. Every login path (including refresh) and both room types check the ban until it is lifted or expires; a ban without an end date is permanent.

---

## 12. Admin tools

Admin routes need the `x-admin-key: <ADMIN_API_KEY>` header. The HTML pages ask for the key in the page.

| Route | What it is |
|-------|------------|
| `/admin/dashboard` | Web dashboard: live metrics, telemetry, match quality, card balance, stress test controls |
| `/admin/gm` | GM panel: search players, grant currency and cards, set levels and trophies, rename, ban, unban, kick, see recent matches |
| `/admin/insights/*` | JSON reports: telemetry overview, funnel, crashes, alerts, pipeline, card balance, match quality, economy, retention cohorts |
| `/admin/replays` · `/admin/replays/:matchId` | Browse any player's replays |
| `/admin/stress/bot-battles/start` · `status` · `stop` | Bot-vs-bot load test |
| `POST /admin/export` | Game data upload used by the Unity exporter |
| `/monitor` | Colyseus room monitor (when `ENABLE_MONITOR=1`) |

Every GM change is pushed to the player's client right away, no relog needed.

**Bot-vs-bot stress test**

Runs full server-side battles between bots to measure how many matches your machine handles:

```bash
npm run stress:bots -- --admin-key=YOUR_ADMIN_KEY --matches=100
npm run stress:bots:stop -- --admin-key=YOUR_ADMIN_KEY
```

Add `--base-url=https://your-domain.com` to test a remote server (the default is `http://localhost:2567`).

Raise `--matches` step by step (100, 200, 500) while you watch CPU, event loop lag and the simulation step time (P95/P99) on the dashboard. If the machine can't keep up, lower `BATTLE_NET_TICK_RATE` first (15 is still smooth), then `BATTLE_TICK_RATE`.

---

## 13. In-app purchases

The server validates every real-money purchase with the store before granting anything.

| Platform | What the client sends |
|----------|-----------------------|
| Google Play | Purchase token |
| Apple App Store | Base64 receipt |
| Stripe | Checkout Session id (`cs_...`) or PaymentIntent id (`pi_...`) |

Store credentials go in the environment:

| Variable | Description |
|----------|-------------|
| `GOOGLE_PLAY_PACKAGE_NAME` | Android package name |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Google Cloud service account (JSON) with access to the Play Developer API |
| `APPLE_BUNDLE_ID` | iOS bundle id |
| `APPLE_SHARED_SECRET` | App Store shared secret |
| `APPLE_IAP_ENVIRONMENT` | `sandbox` or `production` |
| `STRIPE_SECRET_KEY` | `sk_test_...` or `sk_live_...` |

The products are authored in Unity and exported as `Data/iap_products.json` with the rest of the data (the server reloads it on export, no restart):

- every `ShopData` currency pack whose price is **RealMoney** becomes a product: `price.realMoneyProductId` grants the pack's currency and amount;
- the `IAPProductSettings` asset (`Res/GameData/Settings/IAPProductSettings.asset`, assigned on `GameInstance`) lists the other products, such as bundles with several rewards (`Currency`, `UnitCopies`, `Lootbox`). An entry with the same product id as a shop pack replaces it.

The product ids must match the ones registered in Google Play Console, App Store Connect or Stripe. The exported file looks like this:

```json
{
  "products": [
    {
      "productId": "com.yourcompany.yourgame.gems_500",
      "label": "shop_pack_gems_2",
      "rewards": [
        { "type": "currency", "id": "DM", "amount": 500 }
      ]
    }
  ]
}
```

Reward types are `currency`, `unit_copies` and `lootbox`. Products with no valid reward are ignored (logged at load).

**Flow:** the player buys in the store, the client sends `POST /player/iap/validate` with `{ platform, productId, receiptData }`, the server checks the receipt with the store, makes sure that transaction was never used before, grants the rewards in a database transaction and stores the purchase for audits and refunds. Sending the same receipt twice returns the first result without granting again.

---

## 14. Tests and npm scripts

| Command | What it does |
|---------|--------------|
| `npm start` | Run in development with auto-restart on file changes |
| `npm run build` | Compile to `build/` for production |
| `npm test` | Run the test suite (battle rules, targeting, abilities, economy, friends...) |
| `npm run typecheck` | TypeScript check without output |
| `npm run lint` | ESLint, zero warnings allowed |
| `npm run verify` | lint + typecheck + test + build, run it before deploying |
| `npm run debug:grid` | Render the arena grids to `Data/generated/grid_maps_view.html` |
| `npm run debug:lanes` | Validate the lane data in `maps_grid.json` |
| `npm run start:cluster` | Local multi-process cluster (needs Redis) |
| `npm run stress:bots` | Bot-vs-bot load test (see section 12) |

---

## 15. Troubleshooting

| Problem | Fix |
|---------|-----|
| `ECONNREFUSED 127.0.0.1:3306` on start | MySQL is not running, or `MYSQL_HOST` / `MYSQL_PORT` are wrong |
| `ER_BAD_DB_ERROR: Unknown database` | Create the database named in `MYSQL_DATABASE` first |
| `ER_ACCESS_DENIED_ERROR` | Wrong `MYSQL_USERNAME` / `MYSQL_PASSWORD` |
| Redis connection errors on start | `ENABLE_REDIS_MATCHMAKER=1` but Redis is not running. Start Redis or set it to `0` |
| `Invalid production configuration` | `JWT_SECRET` or `ADMIN_API_KEY` is short or a placeholder, or a monitor/debug token is missing. Generate real values |
| Production server loads development settings | `NODE_ENV=production` is not set on the process (see section 6) |
| `EADDRINUSE :2567` | Another server is already running on that port. Stop it or change `PORT` |
| Unity export fails with `401` | `Admin Api Key` in BackendSettings doesn't match `ADMIN_API_KEY` |
| Unity export says "GameInstance not found" | Open the Login scene before exporting |
| `GRID_MAP_NOT_FOUND_FOR_ARENA` | The arena scene is missing from Build Settings or the data was not exported after adding it |
| `PLACEMENT_NOT_ALLOWED` when playing a card | The cell is not a legal deploy cell for that player; check the arena grid with `npm run debug:grid` |
| Players get "seat reservation expired" | Slow devices take long to load the arena; raise `BATTLE_SEAT_RESERVATION_SECONDS` |
| A battle ends when you save a server file | Expected with `npm start` (watch mode) |
| The app connects in the Editor but not on the phone | Use your PC's IP instead of `127.0.0.1`, open port 2567 in the firewall, and use `wss://` for release builds (section 7) |

**Logs**

```bash
pm2 logs clash-server                  # production (PM2)
npm start 2>&1 | tee server.log        # development, also saved to a file
```

Set `DB_LOGGING=1` to see every SQL query, and `BATTLE_VERBOSE_INPUT_LOGS=1` / `BATTLE_VERBOSE_SESSION_LOGS=1` for detailed battle logs.

---

## 16. License

See [LICENSE](LICENSE).
