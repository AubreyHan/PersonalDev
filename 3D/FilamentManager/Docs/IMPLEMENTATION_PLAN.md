# Vibe Coding 实施路线图 (IMPLEMENTATION_PLAN) — FilamentManager

> **版本**：v1.2  
> **使用方式**：在后续新会话中直接按阶段下达指令，例如：  
> *“请根据 `FilamentManager/Docs/IMPLEMENTATION_PLAN.md` 中的 Phase 1 进行编码实现并完成验证。”*

---

## Phase 1：Cloudflare 云端骨架、D1 数据库与鉴权底座

### 1.1 初始化 `cloud-app/` 工程与 D1 迁移
- **目标**：初始化 Cloudflare Workers + Hono + TypeScript + Vitest 工程，编写 `wrangler.toml` 与 `migrations/0001_initial_schema.sql`。
- **产出文件**：
  - `cloud-app/package.json`、`cloud-app/tsconfig.json`、`cloud-app/wrangler.toml`
  - `cloud-app/migrations/0001_initial_schema.sql`（严格按 `SPEC.md` 第 1 节）
  - `cloud-app/worker/index.ts`、`cloud-app/worker/types.ts`
- **验证标准**：
  ```bash
  cd FilamentManager/cloud-app
  npm install
  npx wrangler d1 migrations apply filament-db --local
  ```
  命令退出码为 `0`，本地 D1 成功建立 9 张表（含 `ams_units`）且无 SQL 语法错误。

### 1.2 实现双通道鉴权中间件（Cookie JWT + PBKDF2 改密 + Bearer Token）
- **目标**：实现单用户主密码登录/登出/状态校验/改密（`/api/auth/*`，Web Crypto `PBKDF2-SHA256`，优先读 `app_config` 回退 `env.ADMIN_PASSWORD`），以及 `/api/ingest/*` 的 Bearer Token 拦截器。
- **产出文件**：
  - `cloud-app/worker/middleware/auth.ts`
  - `cloud-app/worker/routes/auth.ts`
  - `cloud-app/tests/auth.test.ts`
- **验证标准**：
  ```bash
  cd FilamentManager/cloud-app && npm test -- tests/auth.test.ts
  ```
  测试覆盖：正确密码返回 `200` + HttpOnly Cookie、错误密码返回 `401`、修改密码写入 D1 后旧密码失效且新密码可用、无 Cookie 调 `/api/spools` 返回 `401`、错误 Bearer Token 调 `/api/ingest/ams-snapshot` 返回 `401`。

---

## Phase 2：云端核心引擎 — AMS 快照同步、耗材库与非拓竹槽位绑定

### 2.1 AMS 全量快照幂等同步引擎
- **目标**：实现 `POST /api/ingest/ams-snapshot`、`POST /api/ingest/heartbeat` 与预留接口 `POST /api/ingest/rfid-scan`，完整落地 `SPEC.md` 2.1 & 2.2 的 4 状态流转与三段式位置管理。
- **产出文件**：
  - `cloud-app/worker/services/amsSync.ts`
  - `cloud-app/worker/routes/ingest.ts`
  - `cloud-app/tests/amsSync.test.ts`
- **验证标准**：
  ```bash
  cd FilamentManager/cloud-app && npm test -- tests/amsSync.test.ts
  ```
  单测必须验证以下 9 个场景全部通过（全程使用 D1 `db.batch()` 原子批处理）：
  1. 首次收到新打印机 7 槽位 AMS 3P 快照自动 Upsert 打印机并创建 `SP-001`..（基于自增 `id` 生成，删卷后不碰撞）；
  2. 重复上报同一快照严格幂等不产生重复记录；
  3. `unopened` 卷进 AMS 自动转 `in_use` 且记录 `opened_at`；
  4. 同机换槽（槽 1 → 槽 5）更新位置不新增记录；
  5. 拔出变空槽后位置归 `无/无/无`、状态转 `opened`；
  6. 收到空 `slots[]` 不误清空原在机耗材；
  7. 已标为 `empty` 的空盘仍在 AMS 快照中时**不自动复活**；
  8. 同一卷跨机移槽（A 机 → B 机，B 快照先到）清理 A 机旧槽位且 A 机后续快照不误归位；
  9. 打印机改名后基于 `loc_printer_id` 仍能准确同步与归位。

### 2.2 耗材库 CRUD、余量校准、打印机/AMS 命名与非拓竹手动绑定槽位
- **目标**：实现 `/api/spools/*`、`/api/printers`、`PATCH /api/printers/:id`、`PATCH /api/printers/:id/ams/:amsId` 与 `/api/printers/:id/slots/:amsId/:slotId/bind`。
- **产出文件**：
  - `cloud-app/worker/routes/spools.ts`
  - `cloud-app/worker/routes/printers.ts`
  - `cloud-app/tests/spoolsAndBind.test.ts`
- **验证标准**：
  ```bash
  cd FilamentManager/cloud-app && npm test -- tests/spoolsAndBind.test.ts
  ```
  单测验证：手工批量创建 3 卷非拓竹耗材、无 RFID 槽位手动绑定后状态转 `in_use`、槽位变空后自动解绑归位 `无/无/无`、打印机与 AMS 自定义重命名后立即同步在机耗材显示名且后续边缘快照不覆盖自定义名、偏差 >15% 返回 `weight_drift_warning=true`、手动校准写入 `spool_weight_logs`。

---

## Phase 3：云端打印项目引擎 — 消耗落库、账本扣减、合并与重命名

### 3.1 打印任务幂等上报与自动扣减余量
- **目标**：实现 `POST /api/ingest/print-job`，按 `dedup_key` 幂等落库，关联官方 RFID 或手绑非拓竹耗材扣减 `remaining_weight_g` 并自动建项目。
- **产出文件**：
  - `cloud-app/worker/services/jobIngest.ts`
  - `cloud-app/tests/jobIngest.test.ts`
- **验证标准**：
  ```bash
  cd FilamentManager/cloud-app && npm test -- tests/jobIngest.test.ts
  ```
  单测验证：正常完成精准扣减、重复 `dedup_key` 不重复扣减、中途取消按 `progress_pct` 折算扣减、手改单盘用量自动回补/补扣线轴余量。

### 3.2 打印项目查询聚合、重命名、多盘合并与拆出
- **目标**：实现 `/api/projects/*` 与 `/api/jobs/*` 全套接口。
- **产出文件**：
  - `cloud-app/worker/services/projectMerge.ts`
  - `cloud-app/worker/routes/projects.ts`
  - `cloud-app/tests/projects.test.ts`
- **验证标准**：
  ```bash
  cd FilamentManager/cloud-app && npm test
  ```
  单测验证：3 个单盘项目一键合并并重命名后，同卷耗材克数准确累加、盘数与成功/失败计数准确、返回数据中打印机/AMS 均展示自定义易记名（非序列号/原始编号）、拆出或删除首盘后两侧项目汇总与 `cover_thumbnail` 实时重算；所有 Worker 测试套件全部绿灯。

---

## Phase 4：PWA 前端开发（React + Vite + Tailwind v4）

### 4.1 PWA 工程配置与登录态骨架
- **目标**：在 `cloud-app/web/` 配置 Vite + Tailwind v4 + `vite-plugin-pwa`（manifest、图标、Service Worker），并配置 `wrangler.toml` 静态资源托管与 `/api/*` 路由共存。
- **产出文件**：
  - `cloud-app/web/vite.config.ts`、`cloud-app/web/src/api/client.ts`
  - `cloud-app/web/src/pages/LoginPage.tsx`、`cloud-app/web/src/App.tsx`
- **验证标准**：
  ```bash
  cd FilamentManager/cloud-app && npm run build
  ```
  构建产物生成 `manifest.webmanifest` 与 `sw.js`，无 TypeScript/Vite 错误。

### 4.2 核心 3 大页面实现（移动优先响应式）
- **目标**：
  1. **耗材库页 (`SpoolsPage`)**：顶部可展开 **P3C / AMS 3P 7 槽位实时看板**（支持「空盘待取出」醒目标注、点击无 RFID 槽位弹窗绑定非拓竹耗材）+ 筛选条 + 耗材卡片列表（色块、编号、三段式位置、余量进度条、偏差提醒）+ 手工录入非拓竹弹窗（使用 `constants/presets.ts` 静态材质预设）+ 单卷详情/校准/一键对齐 AMS/标用完或恢复启用抽屉。
  2. **打印项目页 (`ProjectsPage`)**：带缩略图的项目卡片列表 + 原地重命名 + 多选勾选模式「一键合并项目」+ 项目详情（总克数、分卷耗材汇总、各盘明细与拆出/克数修正）。
  3. **设备与设置页 (`SettingsPage`)**：打印机在线/离线状态、AMS 温湿度、**打印机与各 AMS 单元原地重命名**、最近同步摘要与诊断错误信息、修改管理员密码表单、登出按钮。
- **验证标准**：
  ```bash
  cd FilamentManager/cloud-app && npm run build && npx wrangler dev --local
  ```
  使用 `curl` 及浏览器（移动端 390px 视口 + 桌面端 1280px 视口）验收登录、AMS 模拟数据展示、非拓竹录入/绑定、项目重命名/合并/拆出全链路无控制台报错。

---

## Phase 5：ESXi 无状态边缘采集端（`edge-agent/` + Docker）

### 5.1 MQTT 多打印机监听与全量快照上报
- **目标**：基于已验证的 `probe_p3c_mqtt.py` 协议逻辑，模块化实现多打印机并发 MQTT TLS 监听、30 秒心跳及防刷屏快照上报（含内存重试队列）。
- **产出文件**：
  - `edge-agent/pyproject.toml`、`edge-agent/config.example.yaml`
  - `edge-agent/src/config.py`、`edge-agent/src/mqtt_worker.py`、`edge-agent/src/cloud_client.py`
- **验证标准**：
  ```bash
  cd FilamentManager/edge-agent && uv run pytest tests/test_mqtt_worker.py
  ```

### 5.2 FTPS `.3mf` 精确耗材解析与缩略图压缩
- **目标**：实现局域网 FTPS（隐式 TLS 990 端口）只读拉取当前打印任务的 `.3mf`，解析 `Metadata/slice_info.config` 与 `ams_mapping`，使用 Pillow 压缩 `plate_N.png` 至 `<= 20KB` WebP Data URL，并实现 FTPS 不可用时的 `remain%` 自动降级。
- **产出文件**：
  - `edge-agent/src/ftps_parser.py`、`edge-agent/src/main.py`
  - `edge-agent/tests/test_ftps_parser.py`（使用真实结构的测试 `.3mf` 夹具）
- **验证标准**：
  ```bash
  cd FilamentManager/edge-agent && uv run pytest
  ```
  验证 `.3mf` 解析克数精确到 `0.01g`、缩略图体积 `<= 20KB`、失败打印按 `mc_percent` 正确传递、FTPS 异常优雅降级不崩溃。

### 5.3 Docker 化与 ESXi 部署交付
- **目标**：编写精简 `Dockerfile` 与 `docker-compose.yml`（支持 `restart: unless-stopped`、`network_mode: host` 或标准桥接），并支持一键导出离线部署包至 `FilamentManager/Release/`。
- **产出文件**：
  - `edge-agent/Dockerfile`、`edge-agent/docker-compose.yml`
  - 构建归档（在有 Docker 环境时）：`FilamentManager/Release/filament-edge-agent-v1.0.tar.gz` 与部署说明
- **验证标准**：
  - 在目标 ESXi Linux VM 上 `docker compose up -d` 稳定运行，容器内存占用 `< 80MB`，无任何本地持久化卷依赖。

---

## Phase 6：真机 P3C 联调、Cloudflare 生产发布与验收

1. **真机 P3C 报文核验**：在家里内网运行 `probe_p3c_mqtt.py --once` 或 `edge-agent`（开启 `DEBUG_DUMP_RAW=1`），核实 P3C + AMS 3P 真实 `ams` 与 `ams_mapping` 字段，若有细微差异立即微调解析器。
2. **Cloudflare 生产发布**：
   ```bash
   cd FilamentManager/cloud-app
   npx wrangler d1 create filament-db
   npx wrangler d1 migrations apply filament-db --remote
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put JWT_SECRET
   npx wrangler secret put INGEST_API_TOKEN
   npm run deploy
   ```
3. **端到端验收清单**：
   - [ ] 手机打开 Cloudflare 域名安装 PWA，输入主密码登录，关闭重开免重新登录。
   - [ ] P3C 的 AMS 3P 放入官方耗材 10 秒内自动出现在 PWA 且三段式位置正确；取出后自动变为 `无 / 无 / 无` 且状态 `已拆封`。
   - [ ] 完成一次真实小件打印，PWA 自动弹出带缩略图的打印项目，对应耗材余量精确扣减。
   - [ ] 将 2 个测试打印项目合并并重命名，汇总克数与明细无误。
