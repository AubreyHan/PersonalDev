# 详细设计与接口规范 (SPEC) — FilamentManager

> **版本**：v1.5  
> **日期**：2026-12-03

---

## 1. 数据库 Schema 设计（Cloudflare D1 / SQLite）

- **时间与单位规范**：所有时间戳统一使用 ISO-8601 UTC 字符串（如 `2026-12-03T11:30:00Z`），重量单位统一为克（`REAL`，保留 2 位小数）。
- **D1 原子性约束（重要）**：Cloudflare D1 **禁止手写 `BEGIN TRANSACTION` / `COMMIT` SQL 语句**；所有涉及多表联动的写入（AMS 快照 Diff、打印扣减、项目合并/拆出）均必须使用 D1 原生 **`env.DB.batch([...])`** 保证原子性。
- **`spool_code` 生成策略**：为避免删卷后 `COUNT(*)+1` 碰撞或并发冲突，新线轴插入时先写入临时唯一占位符（如 `TMP-<crypto.randomUUID()>`）拿到 SQLite 自增 `id`，随即更新为 `SP-${String(id).padStart(3, '0')}`（如 `SP-001`、`SP-1000`）。

```sql
-- 1. 系统配置（单用户密码哈希、配置项）
CREATE TABLE app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 2. 打印机设备表（支持多台，由边缘上报自动 Upsert，默认首台为 P3C）
CREATE TABLE printers (
  id TEXT PRIMARY KEY,                  -- 固定取打印机序列号 SN，作为全局稳定主键
  name TEXT NOT NULL,                   -- 易记显示名称，如 "书房 P3C"（表格/统计统一展示此名）
  name_customized INTEGER NOT NULL DEFAULT 0, -- 1=用户已在 PWA 自定义改名，边缘上报不可覆盖
  model TEXT NOT NULL DEFAULT 'P3C',    -- 机型，如 "P3C" / "X1C"
  serial TEXT UNIQUE NOT NULL,          -- 拓竹打印机序列号 SN（仅后台识别与设备详情折叠展示）
  last_seen_at TEXT,                    -- 最近一次心跳/上报时间
  last_gcode_state TEXT,                -- IDLE / RUNNING / PAUSE / FINISH / FAILED
  last_snapshot_summary TEXT,           -- JSON: 最近一次快照同步摘要（诊断用）
  last_sync_error TEXT,                 -- 最近一次边缘采集或 FTPS 告警信息（诊断用）
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 3. AMS 单元表（支持每台打印机挂载多个 AMS 单元及外挂料架，独立命名便于记忆）
CREATE TABLE ams_units (
  printer_id TEXT NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
  ams_id TEXT NOT NULL,                 -- 设备端原始编号，如 "AMS-0" / "AMS-1" / "external"
  name TEXT NOT NULL,                   -- 易记显示名称，如 "顶部 AMS 3P" / "外挂料架"（表格/统计统一展示）
  name_customized INTEGER NOT NULL DEFAULT 0, -- 1=用户已在 PWA 自定义改名，边缘上报不可覆盖
  slot_count INTEGER NOT NULL DEFAULT 4, -- 槽位数（AMS 3P 为 7，传统 AMS 为 4，外挂为 1）
  temp REAL,                            -- 实时温度 (°C)
  humidity INTEGER,                     -- 实时湿度
  dry_time INTEGER DEFAULT 0,           -- 烘干剩余分钟数
  updated_at TEXT NOT NULL,
  PRIMARY KEY (printer_id, ams_id)
);

-- 4. 耗材线轴主表（每卷物理耗材 1 条记录）
CREATE TABLE spools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spool_code TEXT UNIQUE NOT NULL,      -- 递增可读编号，如 "SP-001"
  tray_uuid TEXT UNIQUE,                -- 拓竹官方 RFID 唯一 32 位 HEX（非拓竹为 NULL；非空强制唯一）
  tag_uid TEXT,                         -- 最近一次读取的物理芯片 UID（参考用）
  is_official INTEGER NOT NULL DEFAULT 1, -- 1=拓竹官方RFID, 0=非拓竹手工录入

  -- 基础规格
  brand TEXT NOT NULL DEFAULT 'Bambu Lab',
  material TEXT NOT NULL,               -- 材质大类，如 PLA / PETG / ABS / TPU
  sub_brand TEXT NOT NULL DEFAULT '',   -- 子系列，如 PETG HF / PLA Matte
  tray_info_idx TEXT DEFAULT '',        -- 拓竹官方配置码，如 GFG02
  color_name TEXT NOT NULL DEFAULT '',  -- 颜色名称，如 哑光黑
  color_hex TEXT NOT NULL DEFAULT 'CCCCCCFF', -- RGBA 8位HEX
  diameter_mm REAL NOT NULL DEFAULT 1.75, -- 1.75 或 2.85 (P3C TPU)

  -- 重量与料盘
  spool_type TEXT NOT NULL DEFAULT 'spooled', -- 'spooled'(带盘) | 'refill'(替芯)
  tare_weight_g REAL DEFAULT 250.0,     -- 空盘重(g)
  nominal_weight_g REAL NOT NULL DEFAULT 1000.0, -- 出厂标称满盘容量(g，恒定不变，专用于 AMS remain% 换算与占比展示)
  initial_weight_g REAL NOT NULL DEFAULT 1000.0, -- 本系统入库初始容量(g，随第3/4条反向回溯纠偏动态修正)
  remaining_weight_g REAL NOT NULL DEFAULT 1000.0, -- 账本当前剩余净重(g，允许负值)
  weight_needs_verify INTEGER NOT NULL DEFAULT 0,  -- 1=首次入库时 remain=-1 暂估，待核实
  ams_remain_pct INTEGER,               -- AMS 最近上报的 remain% (0-100，仅作参考)

  -- 4状态生命周期
  status TEXT NOT NULL DEFAULT 'unopened'
    CHECK (status IN ('unopened', 'in_use', 'opened', 'empty')),

  -- 三段式在机位置（逻辑关联严格走 loc_printer_id + loc_ams_id；展示三字段统一存自定义易记名，不在机存 '无'）
  loc_printer_id TEXT REFERENCES printers(id) ON DELETE SET NULL,
  loc_ams_id TEXT,                      -- 对应 ams_units.ams_id，不在机为 NULL
  loc_printer TEXT NOT NULL DEFAULT '无',
  loc_ams TEXT NOT NULL DEFAULT '无',
  loc_slot TEXT NOT NULL DEFAULT '无',

  -- 打印参数与采购备忘
  nozzle_temp_min INTEGER,
  nozzle_temp_max INTEGER,
  bed_temp INTEGER,
  drying_temp INTEGER,
  drying_time_h INTEGER,
  price REAL,
  purchased_at TEXT,
  notes TEXT DEFAULT '',

  -- 生命周期时间戳
  opened_at TEXT,                       -- 首次拆封/首次进 AMS 时间
  finished_at TEXT,                     -- 标记用完时间
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_spools_status ON spools(status);
CREATE INDEX idx_spools_loc_printer_id ON spools(loc_printer_id, status);
CREATE INDEX idx_spools_location ON spools(loc_printer, loc_ams, loc_slot);

-- 5. AMS 实时槽位表（用于前端渲染 AMS 3P 7槽位图 & 非拓竹手动槽位绑定）
CREATE TABLE ams_slots (
  printer_id TEXT NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
  ams_id TEXT NOT NULL,                 -- 如 "AMS-0"、"外挂料架"
  slot_id TEXT NOT NULL,                -- "1".."7"
  is_empty INTEGER NOT NULL DEFAULT 1,
  tray_uuid TEXT,                       -- 当前槽位读到的官方 UUID（无 RFID 为 NULL）
  spool_id INTEGER REFERENCES spools(id) ON DELETE SET NULL, -- 当前关联的线轴（官方自动或非拓竹手绑）
  binding_mode TEXT NOT NULL DEFAULT 'none'
    CHECK (binding_mode IN ('none', 'auto_rfid', 'manual')),
  raw_material TEXT DEFAULT '',         -- 设备端上报的材质展示
  raw_color_hex TEXT DEFAULT '',        -- 设备端上报的颜色展示
  remain_pct INTEGER,                   -- 设备端上报的 remain%
  updated_at TEXT NOT NULL,
  PRIMARY KEY (printer_id, ams_id, slot_id)
);

-- 6. 耗材重量变更流水（用于回溯打印扣减、称重校准与项目修改回补）
CREATE TABLE spool_weight_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spool_id INTEGER NOT NULL REFERENCES spools(id) ON DELETE CASCADE,
  delta_g REAL NOT NULL,                -- 负数为扣减，正数为回补/增加
  after_weight_g REAL NOT NULL,
  reason TEXT NOT NULL,                 -- 'print_job' | 'job_edit' | 'manual_calibrate' | 'ams_align' | 'init'
  ref_job_id INTEGER,
  created_at TEXT NOT NULL
);

-- 7. 打印项目表（支持重命名、多盘合并）
CREATE TABLE print_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,                   -- 项目名称（默认源自首盘切片名，支持随时重命名）
  cover_thumbnail TEXT,                 -- Data URL (data:image/webp;base64,...) 压缩封面 <=20KB
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 8. 单次打印记录表（Print Job，多盘归属于同一个 PrintProject）
CREATE TABLE print_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES print_projects(id) ON DELETE CASCADE,
  printer_id TEXT NOT NULL REFERENCES printers(id),
  dedup_key TEXT UNIQUE NOT NULL,       -- 幂等防重键: 优先 "{serial}:{subtask_id}"，无 subtask_id 时退回 "{serial}:{gcode_file}:{finished_5min_bucket}"
  plate_name TEXT NOT NULL,             -- 原始切片/分盘名称
  gcode_file TEXT DEFAULT '',           -- 原始 .3mf 路径
  status TEXT NOT NULL CHECK (status IN ('finished', 'failed', 'cancelled')),
  progress_pct INTEGER NOT NULL DEFAULT 100, -- 结束时的 mc_percent (0-100)
  duration_sec INTEGER NOT NULL DEFAULT 0,   -- 打印实际时长(秒)
  usage_source TEXT NOT NULL DEFAULT '3mf'
    CHECK (usage_source IN ('3mf', 'ams_estimate', 'manual')),
  thumbnail TEXT,                       -- 该盘缩略图 Data URL (<=20KB)
  started_at TEXT,
  finished_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_print_jobs_project ON print_jobs(project_id);

-- 9. 单次打印的各卷耗材消耗明细
CREATE TABLE print_job_usages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES print_jobs(id) ON DELETE CASCADE,
  spool_id INTEGER REFERENCES spools(id) ON DELETE SET NULL, -- 可为空（若打印时使用未绑定非拓竹槽位）
  ams_id TEXT DEFAULT '',
  slot_id TEXT DEFAULT '',
  material_snapshot TEXT NOT NULL,      -- 快照：防止以后删卷后历史报表丢失材质/颜色
  color_hex_snapshot TEXT NOT NULL,
  planned_g REAL NOT NULL DEFAULT 0,    -- .3mf 标称消耗克数
  used_g REAL NOT NULL DEFAULT 0,       -- 实际计入克数（完成=planned_g；失败=planned_g*progress%；可手改）
  created_at TEXT NOT NULL
);

CREATE INDEX idx_job_usages_job ON print_job_usages(job_id);
CREATE INDEX idx_job_usages_spool ON print_job_usages(spool_id);
```

---

## 2. 核心业务规则与状态机

### 2.1 耗材 4 状态流转表

| 当前状态 | 触发事件 | 目标状态 | 位置更新 (`打印机/AMS/槽位`) | 附加副作用 |
| :--- | :--- | :--- | :--- | :--- |
| `unopened` | 首次进入 AMS（自动 RFID 或手绑） | `in_use` | `P / A / S` | 写入 `opened_at = now()` |
| `opened` | 放入 AMS（自动 RFID 或手绑） | `in_use` | `P / A / S` | 保留原 `opened_at` |
| `in_use` | 同机换槽 / 跨机换槽 | `in_use` | `新P / 新A / 新S` | 原槽位记录清空 |
| `in_use` | 从 AMS 取出（在线确认槽空或换卷） | `opened` | `无 / 无 / 无` | 无 |
| 任意非 `empty` | 用户手动标记用完（或读卡盒用完模式） | `empty` | `无 / 无 / 无` | 写入 `finished_at = now()`，若在槽位表则解绑 |
| `empty` | 仍在 AMS 槽位中（尚未拔盘） | `empty` | `无 / 无 / 无` | **不自动复活**；槽位看板标注「空盘待取出」 |
| `empty` | 用户手动点击「恢复启用」 | `opened` | `无 / 无 / 无` | 清空 `finished_at`，此后重新参与 AMS 自动入槽 |

### 2.2 AMS 全量快照幂等 Diff 算法（`POST /api/ingest/ams-snapshot`）

输入：某台打印机 `printer_serial`（即 `printer_id`）、`printer_name`、`printer_model` 及当前全部 AMS 单元与槽位列表 `slots[]`。

0. **自动 Upsert 打印机与 AMS 单元（Zero-Config + 保护自定义名称）**：
   - 无论 `slots` 是否为空，先按 `id = printer_serial` 执行 Upsert 刷新 `model`、`last_seen_at`、`last_gcode_state`；**仅在首次插入或 `name_customized = 0` 时写入边缘上报的 `printer_name`**（已自定义名称绝不被覆盖）。读取最终生效的 `effective_printer_name`。
   - 遍历 `ams_units[]`（以及 `slots[]` 中出现的 `ams_id`），在 `ams_units` 表中 Upsert `slot_count`、`temp`、`humidity`、`dry_time`；同样**仅在首次插入或 `name_customized = 0` 时生成默认名**（如 7 槽默认 `AMS 3P`、外挂默认 `外挂料架`、其余默认 `ams_id`），读取每个 `ams_id` 对应的最终展示名 `effective_ams_name`。
1. **前置校验**：仅当 `slots` 非空时执行槽位 Diff（空列表视为报文不完整，只保留心跳，**不触发任何取出归位**）。
2. **遍历本次快照中的每个槽位 `(ams_id, slot_id)`**：
   - **情况 A：官方 RFID 槽位（`tray_uuid` 非空且不等于 32 个 `0`）**
     - 查询 `spools WHERE tray_uuid = ?`：
       - **不存在**：自动新建线轴（基于自增 `id` 生成 `spool_code`、`is_official = 1`、初始净重取芯片 `tray_weight_g` 默认 `1000`；若 `remain_pct >= 0` 则 `remaining_weight_g = round(initial * remain_pct / 100, 2)`，否则 `remaining_weight_g = initial`；**当 `remain_pct` 为空或 `>= 100` 时置 `weight_needs_verify = 1`** 防止其他设备用过的旧卷被永久错锁为 1000g；`status = 'in_use'`、`loc_printer_id = printer_id`、`loc_ams_id = ams_id`、`loc_printer = effective_printer_name`、`loc_ams = effective_ams_name`、`loc_slot = slot_id`、`opened_at = now()`），并写 `spool_weight_logs(reason='init')`。
       - **已存在且 `status == 'empty'`**：**不复活为 `in_use`**，保持 `status = 'empty'` 与 `无/无/无`；在 `ams_slots` 写入 `binding_mode = 'auto_rfid', spool_id = spool.id`，供前端识别为空盘待取出。
       - **已存在且 `status != 'empty'`**：更新 `status = 'in_use'`、`loc_printer_id / loc_ams_id` 与展示名 `loc_printer = effective_printer_name / loc_ams = effective_ams_name / loc_slot = slot_id`、`ams_remain_pct = remain_pct`；若原 `status == 'unopened'` 则设置 `opened_at = now()`；**若当前 `weight_needs_verify == 1` 且新上报 `remain_pct < 100`，自动执行首次纠偏**（将 `remaining_weight_g` 更新为 `round(initial * remain_pct / 100, 2)`、`weight_needs_verify = 0` 并记 `spool_weight_logs(reason='ams_init_sync')`）；其余已核实线轴**绝不覆盖** `remaining_weight_g`。
     - **跨机/同机移卷去重**：先将 `ams_slots` 中其他指向该 `spool.id` 的旧槽位清空（`WHERE spool_id = ? AND NOT (printer_id = ? AND ams_id = ? AND slot_id = ?)`），再 Upsert 当前槽位 `binding_mode = 'auto_rfid', spool_id = spool.id`。
   - **情况 B：无 RFID 但有料槽位（`tray_uuid` 为空或全 0，但 `material` 或 `color_hex` 非空）**
     - 检查 `ams_slots` 原记录：如果 `binding_mode == 'manual'` 且原绑定 `spool_id` 存在且 `status != 'empty'`，**保留该手动绑定关系**；仅刷新 `raw_material`、`raw_color_hex`、`remain_pct`。
     - 否则重置当前槽位为 `is_empty = 0, binding_mode = 'none', spool_id = NULL`。
   - **情况 C：空槽（`is_empty == true` 或无 `tray_uuid` 且无材质/颜色）**
     - 更新 `ams_slots` 为 `is_empty = 1, tray_uuid = NULL, binding_mode = 'none', spool_id = NULL`。
3. **统一处理已取出耗材（防漏不误清空）**：
   - 收集本次快照处理后，所有仍挂在该 `printer_id` 且非 `empty` 的 `ams_slots.spool_id` 集合 `active_spool_ids`。
   - 查询 `spools WHERE loc_printer_id = ? AND status = 'in_use'`：凡 `id NOT IN active_spool_ids` 的记录，一律通过 `env.DB.batch()` 更新为：
     `loc_printer_id = NULL, loc_ams_id = NULL, loc_printer = '无', loc_ams = '无', loc_slot = '无', status = 'opened'`。
   - 同时清理 `ams_slots` 中不再存在于本次快照中的已拔出/移除的扩展 AMS 单元槽位。

### 2.3 打印任务 `.3mf` 解析、账本扣减与封面刷新规则

1. **边缘端解析 `.3mf`（Zip 格式）与防重键**：
   - 读取 `Metadata/slice_info.config`（XML），定位当前打印盘 `<plate>` 下的 `<filament id="..." type="..." color="..." used_g="..." used_m="..."/>`。
   - 结合打印过程中追踪的 `ams_mapping` 与实际激活过的槽位记录（兼容 P3C 多头映射及 AMS 自动续料 Auto-Refill 场景；若触发续料切槽，优先将用量归属至实际供料槽位或按两槽 `remain%` 变化拆分），把每条 `<filament>` 映射到真实的 `(ams_id, slot_id, tray_uuid)`。
   - 读取 `Metadata/plate_<index>.png`，使用 Pillow 等比缩放到最长边 `256px`，编码为 WebP（质量 `75`，目标体积 `<= 20KB`，超过则降至质量 `55` 或 `192px`），转 Base64 Data URL。
   - 生成稳定 `dedup_key`：当 MQTT 存在非空且非 `"0"` 的 `subtask_id` 时，固定用 `{printer_serial}:{subtask_id}`；否则用 `{printer_serial}:{gcode_file}:{finished_5min_bucket}`（按 5 分钟整点取整），避免边缘重启导致重复扣减。
2. **云端幂等落库（`POST /api/ingest/print-job`）**：
   - 先自动 `UPSERT printers`（确保外键存在），再查 `print_jobs WHERE dedup_key = ?`，若已存在直接返回 `200 OK { "deduplicated": true }`。
   - 为每条 `usage` 匹配线轴：优先按上报的 `tray_uuid` 查 `spools`，若无 `tray_uuid` 则查当前 `ams_slots(printer_id, ams_id, slot_id)` 上 `binding_mode = 'manual'` 绑定的 `spool_id`。
   - 计算实际消耗 `used_g`：
     - `status == 'finished'`：`used_g = planned_g`；
     - `status in ('failed', 'cancelled')`：`used_g = round(planned_g * progress_pct / 100, 2)`。
   - 通过 `env.DB.batch()` 原子执行：创建 `print_projects` + `print_jobs` + `print_job_usages`，对匹配到 `spool_id` 的线轴执行 `remaining_weight_g = round(remaining_weight_g - used_g, 2)`（**允许扣减为负数**以保留超额消耗量，待耗材最终用完时再统一回溯纠偏）并写入 `spool_weight_logs(delta_g = -used_g, reason = 'print_job')`。
3. **统一反向回溯纠偏引擎（覆盖中途实测与终盘用完两类场景）**：
   - **触发源**：
     - **中途识别实际容量**：AMS 首次测出 `< 100%` 实际余量（`ams_init_sync`）、用户电子秤毛重去皮/手动校准（`manual_calibrate`）、一键对齐 AMS（`ams_align`），以此刻实测克数 `T` 为锚点回溯；
     - **物理用完归档**：打印机上报断料告警（`POST /api/ingest/filament-runout`）或在 PWA 手动触发 `POST /api/spools/:id/reconcile-empty`，以 `T = 0g` 为锚点回溯并置 `status = 'empty'`（自动移入独立「已用完」页面，不再出现在现有库存中）。
   - **统一回溯算法（严格闭合，不改打印用量）**：保持历次打印消耗 `print_job_usages.used_g` 与 `print_job` 流水 `delta_g` 不变，从目标锚点 `T` 倒序重算此前所有 `spool_weight_logs`：
     - 消费类流水（`print_job` / `job_edit`）：置 `after_weight_g = expectedAfter`，反推 `expectedAfter = expectedAfter - delta_g`；
     - 中途估算/校准流水（`ams_init_sync` / `manual_calibrate` / `ams_align`）：置 `after_weight_g = expectedAfter, delta_g = 0` 继续穿透向上回溯；
     - 初始入库流水（`init`）：置 `delta_g = after_weight_g = max(0, expectedAfter)`，同步修正 `spools.initial_weight_g`（不改动 `nominal_weight_g`），并追加审计流水。
3. **项目封面自动刷新规则**：
   - 在执行**合并项目**、**拆出单盘**或**删除单盘**后，所有受影响的 `print_projects` 均自动将 `cover_thumbnail` 重算为该项目下剩余 `print_jobs` 中最早一盘（按 `finished_at ASC`）非空 `thumbnail`（若均无图则置 `NULL`）。
4. **偏差检测规则**：
   - 在线轴查询响应中动态计算：`ams_est_g = initial_weight_g * ams_remain_pct / 100`。
   - 当 `ams_remain_pct IS NOT NULL` 且 `initial_weight_g > 0` 且 `ABS(remaining_weight_g - ams_est_g) / initial_weight_g > 0.15` 时，返回 `weight_drift_warning = true` 提示用户校准。

---

## 3. REST API 契约规范

### 3.1 鉴权接口（`/api/auth/*`）

- 密码校验顺序：先查 `app_config['admin_password_hash']`（格式 `pbkdf2_sha256$<iterations>$<salt_hex>$<hash_hex>`，使用 Web Crypto API 常量时间比对）；若 D1 尚无记录，则常量时间比对 `env.ADMIN_PASSWORD`。

| 方法 | 路径 | 说明 | 请求体 | 响应 |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/login` | 单用户密码登录 | `{ "password": "..." }` | `200` + `Set-Cookie: fm_session=<jwt>; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000` |
| `POST` | `/api/auth/logout` | 退出登录 | 无 | `200` + 清除 Cookie |
| `GET` | `/api/auth/me` | 检查登录态 | 无 | `200 { "authenticated": true }` 或 `401` |
| `POST` | `/api/auth/change-password` | 修改主密码（需已登录） | `{ "current_password": "...", "new_password": "..." }` | `200 { "ok": true }`（将新 PBKDF2-SHA256 哈希写入 `app_config` 并刷新 Cookie） |

### 3.2 边缘采集接口（`/api/ingest/*`，强制 `Authorization: Bearer <INGEST_API_TOKEN>`）

#### `POST /api/ingest/ams-snapshot`
上报单台打印机完整 AMS 快照与心跳。
- **Request Body**：
```json
{
  "printer_serial": "331L9A01B6B0709682",
  "printer_name": "P3C",
  "printer_model": "P3C",
  "gcode_state": "IDLE",
  "ams_units": [
    { "ams_id": "AMS-0", "slot_count": 7, "temp": 26.5, "humidity": 24, "dry_time": 0 }
  ],
  "slots": [
    {
      "ams_id": "AMS-0",
      "slot_id": "1",
      "is_empty": false,
      "tray_uuid": "A1B2C3D4E5F60001A1B2C3D4E5F60001",
      "tag_uid": "0411223344556677",
      "material": "PETG",
      "sub_brand": "PETG HF",
      "tray_info_idx": "GFG02",
      "color_hex": "000000FF",
      "tray_weight_g": 1000,
      "remain_pct": 86,
      "nozzle_temp_min": 230,
      "nozzle_temp_max": 260,
      "bed_temp": 70,
      "drying_temp": 65,
      "drying_time_h": 8
    }
  ]
}
```
- **Response `200 OK`**：
```json
{
  "ok": true,
  "created_spools": ["SP-001"],
  "updated_spools": ["SP-002"],
  "removed_spools": ["SP-003"]
}
```

#### `POST /api/ingest/print-job`
打印完成/失败/取消后上报消耗与缩略图（幂等）。
- **Request Body**：
```json
{
  "printer_serial": "331L9A01B6B0709682",
  "dedup_key": "331L9A01B6B0709682:982311:2026-12-03T12:00:00Z",
  "plate_name": "MINISO_Car_Holder_plate_1",
  "gcode_file": "/cache/MINISO_Car_Holder.3mf",
  "status": "finished",
  "progress_pct": 100,
  "duration_sec": 5420,
  "usage_source": "3mf",
  "thumbnail": "data:image/webp;base64,...",
  "started_at": "2026-12-03T10:30:00Z",
  "finished_at": "2026-12-03T12:00:20Z",
  "usages": [
    {
      "ams_id": "AMS-0",
      "slot_id": "1",
      "tray_uuid": "A1B2C3D4E5F60001A1B2C3D4E5F60001",
      "material": "PETG HF",
      "color_hex": "000000FF",
      "planned_g": 42.35
    }
  ]
}
```
- **Response**：首次 `201 Created`，重复 `200 OK`：`{ "ok": true, "deduplicated": false, "project_id": 12, "job_id": 34 }`

#### `POST /api/ingest/heartbeat`
边缘端每 30 秒保活心跳（自动 Upsert 打印机，不修改槽位，仅更新 `printers.last_seen_at`、`last_gcode_state` 与可选 `last_sync_error`）。
- **Request Body**：
```json
{
  "printer_serial": "331L9A01B6B0709682",
  "printer_name": "P3C",
  "printer_model": "P3C",
  "gcode_state": "IDLE",
  "last_sync_error": null
}
```

#### `POST /api/ingest/filament-runout`
边缘端检测到打印中断料或自动续料耗尽时上报，触发目标线轴归零并反向回溯历史余量直至初始入库容量（幂等）。
- **Request Body**：`{ "printer_serial": "...", "tray_uuid"?: "...", "ams_id"?: "AMS-33", "slot_id"?: "1", "hms_code"?: "07008011", "reason"?: "print_error_runout" }`

#### `POST /api/ingest/rfid-scan` *(Phase 2 预留)*
读卡器单卷刷卡接口，请求含 `mode: "register" | "lookup" | "finish"` 及解密后的 RFID 字段，供后续硬件到货直接对接。

---

### 3.3 PWA 管理接口（`/api/*`，强制登录 Cookie）

| 方法 | 路径 | 功能说明 |
| :--- | :--- | :--- |
| `GET` | `/api/spools` | 列表查询，支持 `?status=&material=&search=&in_printer=1`；返回含 `weight_drift_warning` |
| `POST` | `/api/spools` | 手工录入非拓竹耗材（支持 `quantity: 1..20` 批量创建） |
| `GET` | `/api/spools/:id` | 单卷详情 + 最近 20 条重量变更流水 + 关联打印记录 |
| `PATCH` | `/api/spools/:id` | 编辑耗材信息、校准剩余克数（自动写 `spool_weight_logs`）、一键对齐 AMS 估算或改状态 |
| `DELETE` | `/api/spools/:id` | 删除线轴（已关联历史打印记录的仅将 `usage.spool_id` 置空，不破坏历史项目报表） |
| `GET` | `/api/printers` | 获取所有打印机（含自定义名称）、在线状态（`now - last_seen_at <= 90s`）、各 `ams_units`（自定义名称与温湿度）及实时槽位列表 |
| `PATCH` | `/api/printers/:id` | **重命名打印机** `{ "name": "书房 P3C" }`（置 `name_customized = 1` 并同步刷新该机在机线轴 `loc_printer`） |
| `PATCH` | `/api/printers/:id/ams/:amsId` | **重命名 AMS 单元** `{ "name": "顶部 AMS 3P" }`（置 `name_customized = 1` 并同步刷新该 AMS 在机线轴 `loc_ams`） |
| `POST` | `/api/printers/:id/slots/:amsId/:slotId/bind` | 为无 RFID 槽位手动绑定非拓竹耗材 `{ "spool_id": 5 }`（传 `null` 为解绑） |
| `GET` | `/api/projects` | 打印项目列表（每项聚合：总克数、总盘数、成功/失败数、总耗时、各耗材汇总、封面图；**所有打印机/AMS 字段均 JOIN 返回自定义名称**） |
| `GET` | `/api/projects/:id` | 项目详情：按耗材卷聚合明细 + 包含的所有分盘 `jobs[]` 列表（每盘与每条消耗均返回 `printer_name` 与 `ams_name` 自定义名称而非序列号） |
| `PATCH` | `/api/projects/:id` | **重命名打印项目** `{ "name": "车载支架完整版" }` |
| `POST` | `/api/projects/merge` | **合并多个项目** `{ "project_ids": [1, 2, 3], "target_name": "合并后名称" }` |
| `POST` | `/api/jobs/:jobId/detach` | **拆出误合并的单盘**（拆为新独立项目或移入指定 `target_project_id`） |
| `PATCH` | `/api/jobs/:jobId/usages/:usageId` | 修正单盘某卷耗材的实际消耗克数（自动按差值回补/扣减对应 `spools.remaining_weight_g`） |
| `DELETE` | `/api/jobs/:jobId` | 删除单条打印记录（可选参数 `?refund_weight=1` 回补已扣克数；若所属项目无剩余盘则一并清理空项目，否则刷新项目封面） |

#### 关键管理接口详细 Request / Response 契约

1. **`POST /api/spools`（手工录入非拓竹耗材，支持批量）**
   - Request：`{ "brand": "eSUN", "material": "PLA", "sub_brand": "PLA+", "color_name": "冷白", "color_hex": "FFFFFFFF", "initial_weight_g": 1000, "remaining_weight_g": 1000, "diameter_mm": 1.75, "spool_type": "spooled", "tare_weight_g": 230, "status": "unopened", "nozzle_temp_min": 205, "nozzle_temp_max": 225, "bed_temp": 60, "drying_temp": 55, "drying_time_h": 6, "price": 79, "notes": "", "quantity": 1 }`
   - 必填字段：`brand`、`material`、`color_hex`、`initial_weight_g`（其余选填，`quantity` 默认 `1`，范围 `1..20`）。
   - Response `201`：`{ "ok": true, "spools": [ { "id": 5, "spool_code": "SP-005", ... } ] }`

2. **`PATCH /api/spools/:id`（编辑 / 余量校准 / 毛重去皮 / 确认满卷 / 一键对齐 AMS / 状态切换）**
   - Request（全字段可选）：`{ "brand"?, "material"?, "sub_brand"?, "color_name"?, "color_hex"?, "initial_weight_g"?, "remaining_weight_g"?, "align_with_ams"?: true, "confirm_weight"?: true, "status"?: "unopened" | "opened" | "empty", "tare_weight_g"?, "nozzle_temp_min"?, "nozzle_temp_max"?, "bed_temp"?, "drying_temp"?, "drying_time_h"?, "price"?, "notes"? }`
   - 规则：传入 `align_with_ams: true` 时以 `round(initial_weight_g * ams_remain_pct / 100, 2)` 覆盖 `remaining_weight_g` 并记 `reason='ams_align'`；传入 `confirm_weight: true` 时直接清除 `weight_needs_verify = 0`（锁定当前满卷克数）；传 `status: 'empty'` 时同步清空在机位置、写 `finished_at` 并在 `ams_slots` 解除手绑；传 `status: 'opened'` 从 `empty` 恢复时清空 `finished_at`。
   - Response `200`：`{ "ok": true, "spool": { ... } }`

3. **`PATCH /api/printers/:id` 与 `PATCH /api/printers/:id/ams/:amsId`（打印机与 AMS 重命名，自动同步已有库存）**
   - Request：`{ "name": "书房 P3C" }`（非空，长度 `1..40` 字符）
   - 规则（不依赖边缘上报，改名瞬间通过 `env.DB.batch()` 原子同步全部已有库存）：
     - 重命名打印机：更新 `printers SET name = ?, name_customized = 1, updated_at = ?`，并在同一 `batch` 中执行 `UPDATE spools SET loc_printer = ?, updated_at = ? WHERE loc_printer_id = ?`。
     - 重命名 AMS：更新 `ams_units SET name = ?, name_customized = 1, updated_at = ?`，并在同一 `batch` 中执行 `UPDATE spools SET loc_ams = ?, updated_at = ? WHERE loc_printer_id = ? AND loc_ams_id = ?`。
   - 读取兜底：`GET /api/spools` 与 `GET /api/projects` 均关联 `printers` / `ams_units` 最新名称，确保已有库存与历史统计永不出现旧名残留。
   - Response `200`：`{ "ok": true, "name": "书房 P3C", "updated_spools_count": 3 }`

4. **`POST /api/printers/:id/slots/:amsId/:slotId/bind`（非拓竹手动绑定/解绑）**
   - Request：`{ "spool_id": 5 }`（传 `null` 为解绑）
   - 校验：仅允许操作 `is_empty = 0` 且 `binding_mode != 'auto_rfid'` 的无 RFID 槽位；目标 `spool` 须存在且 `status != 'empty'`。若原槽位有其他手绑卷先解绑；绑定后将目标线轴位置设为该槽位（写入 `loc_printer_id / loc_ams_id` 及对应 `printers.name / ams_units.name` 自定义显示名）、状态设为 `in_use`（原 `unopened` 补记 `opened_at`）。
   - Response `200`：`{ "ok": true, "slot": { ... }, "spool": { ... } }`

5. **`GET /api/projects`（项目汇总列表响应结构）**
   - Response `200`：
```json
{
  "projects": [
    {
      "id": 12,
      "name": "车载支架完整版",
      "cover_thumbnail": "data:image/webp;base64,...",
      "job_count": 3,
      "finished_count": 2,
      "failed_count": 1,
      "total_used_g": 100.0,
      "total_duration_sec": 12450,
      "last_printed_at": "2026-12-03T12:00:20Z",
      "material_summary": [
        { "spool_id": 1, "spool_code": "SP-001", "material": "PETG HF", "color_hex": "000000FF", "used_g": 75.0 },
        { "spool_id": 2, "spool_code": "SP-002", "material": "PLA Matte", "color_hex": "FFFFFFFF", "used_g": 25.0 }
      ]
    }
  ]
}
```

6. **`POST /api/projects/merge`（多盘合并）**
   - Request：`{ "project_ids": [1, 2, 3], "target_name": "车载支架完整版" }`（`project_ids` 至少 2 个，均须存在）
   - 规则：保留 `project_ids[0]` 作为目标项目并重命名为 `target_name`，将其余项目下所有 `print_jobs.project_id` 迁移至目标项目，删除其余空项目并重算目标项目 `cover_thumbnail`（`env.DB.batch()` 原子执行）。
   - Response `200`：`{ "ok": true, "project_id": 1 }`

7. **`POST /api/jobs/:jobId/detach`（拆出单盘）**
   - Request：`{ "target_project_id"?: 8, "new_project_name"?: "Plate3 独立" }`（不传 `target_project_id` 则创建新项目）
   - 规则：若原项目仅剩这 1 盘且未指定 `target_project_id`，返回 `400` 拒绝无意义自拆；拆出后分别重算原项目与目标项目 `cover_thumbnail`（若原项目变空则删除）。
   - Response `200`：`{ "ok": true, "new_project_id": 15 }`

8. **`PATCH /api/jobs/:jobId/usages/:usageId`（修正单盘耗材克数）**
   - Request：`{ "used_g": 38.0 }`（`>= 0`）
   - 规则：计算 `diff = new_used_g - old_used_g`；若关联了 `spool_id`，同步调整 `spools.remaining_weight_g = round(remaining_weight_g - diff, 2)`（允许扣为负数）并写入 `spool_weight_logs(delta_g = -diff, reason = 'job_edit', ref_job_id = jobId)`。
   - Response `200`：`{ "ok": true, "usage": { ... }, "spool_remaining_g": 862.0 }`

9. **打印项目删除与回收站（v1.6，绝不退回耗材余量，7 天自动清除）**
   - `print_projects` 新增 `deleted_at TEXT DEFAULT NULL`（Migration `0003_project_recycle_bin.sql`）。
   - **`DELETE /api/projects/:id`**：软删除项目（写入 `deleted_at = now`），移入回收站，保留全部分盘与消耗快照，**绝不退回耗材余量**。Response `200`：`{ "ok": true, "id": 12, "deleted_at": "...", "expires_at": "..." }`。
   - **`DELETE /api/jobs/:jobId`**：删除单盘记录（绝不退回耗材余量）；若该分盘为所属项目的唯一记录，直接将整个项目移入回收站并保留分盘以便 7 天内恢复（`moved_to_trash: true`）；否则移除该分盘并刷新项目封面图。
   - **`GET /api/projects/trash`**：先清理超 7 天过期记录，再返回回收站内项目列表（含 `deleted_at` 与 `expires_at`）；`GET /api/projects` 同步返回 `trash_count`。
   - **`POST /api/projects/:id/restore`**：将未过期的回收站项目恢复至正常项目列表（`deleted_at = NULL`）。
   - **`DELETE /api/projects/:id/permanent`** / **`DELETE /api/projects/trash`**：立即彻底删除单个回收站项目或清空回收站（级联清除 `print_jobs` 与 `print_job_usages`，不影响耗材库存）。
   - **7 天自动清除双重兜底**：每日 Cloudflare Workers Cron Trigger（`0 3 * * *`）调用 `purgeExpiredTrashedProjects`，同时访问项目/回收站/详情接口时惰性清理 `deleted_at <= now - 7d` 的记录。

---

## 4. 边界与异常处理矩阵

| 异常场景 | 处理策略 |
| :--- | :--- |
| P3C 关机 / 局域网断开 | `edge-agent` 停止推送快照，仅自动重连 MQTT；云端保留原在机位置，90 秒后在 PWA 显示“设备离线”。 |
| ESXi 容器重启 / 外网短暂断连 | 内存中保留最多 50 条待发 `print-job` 指数退避重试；容器重启恢复连接后发一次 `pushall` 全量快照，D1 自动对齐最新 AMS 状态。 |
| P3C 新固件字段变化（如 `vir_slot` / 新字段名） | `edge-agent` 支持 `DEBUG_DUMP_RAW=1` 将首包完整报文输出供核对，并容错解析任意槽位数量（不写死 4 槽或 7 槽）。 |
| FTPS 无法下载 `.3mf`（如云端任务未缓存或权限受限） | 自动降级为本次打印前后 `remain%` 差值估算，`usage_source='ams_estimate'`，不阻塞打印记录落库。 |
| 打印任务结束 MQTT 连续发多次 `FINISH` | 通过 `print_jobs.dedup_key` 唯一约束在云端严格幂等，确保只建 1 条记录、只扣 1 次克数。 |
| 缩略图缺失或超大 | 边缘端统一压缩为 `<= 20KB`；若 `.3mf` 中无缩略图则留空，前端展示材质色块占位图。 |
| 同一物理耗材被标为 `empty` 但空盘尚未从 AMS 拔出 | 保持 `empty` 状态与 `无/无/无` **不自动复活**，防止状态震荡；在 AMS 槽位看板醒目标注「空盘待取出」，仅用户手动点「恢复启用」后才重新自动入槽。 |
| 同一卷耗材从打印机 A 挪到打印机 B（快照乱序到达） | B 机快照入库时同步清理该 `spool_id` 在 A 机 `ams_slots` 的旧绑定；A 机后续快照因按 `loc_printer_id = A` 匹配，不会误将已迁至 B 机的线轴归位。 |
| 用户在 PWA 修改打印机或 AMS 自定义名称 | 归位与槽位关联均基于稳定主键 `(loc_printer_id, loc_ams_id)`；改名时置 `name_customized = 1` 防止被边缘默认上报覆盖，并同步刷新所有在机线轴展示名；历史打印项目查询通过 `JOIN printers / ams_units` 实时呈现最新自定义名称。 |
