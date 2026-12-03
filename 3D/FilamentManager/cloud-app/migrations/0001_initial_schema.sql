-- FilamentManager D1 Initial Schema (SPEC v1.2, 9 tables)

-- 1. 系统配置（单用户密码哈希、配置项）
CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 2. 打印机设备表（支持多台，由边缘上报自动 Upsert，默认首台为 P3C）
CREATE TABLE IF NOT EXISTS printers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_customized INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL DEFAULT 'P3C',
  serial TEXT UNIQUE NOT NULL,
  last_seen_at TEXT,
  last_gcode_state TEXT,
  last_snapshot_summary TEXT,
  last_sync_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 3. AMS 单元表（支持每台打印机挂载多个 AMS 单元及外挂料架，独立命名便于记忆）
CREATE TABLE IF NOT EXISTS ams_units (
  printer_id TEXT NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
  ams_id TEXT NOT NULL,
  name TEXT NOT NULL,
  name_customized INTEGER NOT NULL DEFAULT 0,
  slot_count INTEGER NOT NULL DEFAULT 4,
  temp REAL,
  humidity INTEGER,
  dry_time INTEGER DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (printer_id, ams_id)
);

-- 4. 耗材线轴主表（每卷物理耗材 1 条记录）
CREATE TABLE IF NOT EXISTS spools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spool_code TEXT UNIQUE NOT NULL,
  tray_uuid TEXT UNIQUE,
  tag_uid TEXT,
  is_official INTEGER NOT NULL DEFAULT 1,

  -- 基础规格
  brand TEXT NOT NULL DEFAULT 'Bambu Lab',
  material TEXT NOT NULL,
  sub_brand TEXT NOT NULL DEFAULT '',
  tray_info_idx TEXT DEFAULT '',
  color_name TEXT NOT NULL DEFAULT '',
  color_hex TEXT NOT NULL DEFAULT 'CCCCCCFF',
  diameter_mm REAL NOT NULL DEFAULT 1.75,

  -- 重量与料盘
  spool_type TEXT NOT NULL DEFAULT 'spooled',
  tare_weight_g REAL DEFAULT 250.0,
  initial_weight_g REAL NOT NULL DEFAULT 1000.0,
  remaining_weight_g REAL NOT NULL DEFAULT 1000.0,
  weight_needs_verify INTEGER NOT NULL DEFAULT 0,
  ams_remain_pct INTEGER,

  -- 4状态生命周期
  status TEXT NOT NULL DEFAULT 'unopened'
    CHECK (status IN ('unopened', 'in_use', 'opened', 'empty')),

  -- 三段式在机位置（逻辑关联严格走 loc_printer_id + loc_ams_id；展示三字段统一存自定义易记名，不在机存 '无'）
  loc_printer_id TEXT REFERENCES printers(id) ON DELETE SET NULL,
  loc_ams_id TEXT,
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
  opened_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_spools_status ON spools(status);
CREATE INDEX IF NOT EXISTS idx_spools_loc_printer_id ON spools(loc_printer_id, status);
CREATE INDEX IF NOT EXISTS idx_spools_location ON spools(loc_printer, loc_ams, loc_slot);

-- 5. AMS 实时槽位表（用于前端渲染 AMS 3P 7槽位图 & 非拓竹手动槽位绑定）
CREATE TABLE IF NOT EXISTS ams_slots (
  printer_id TEXT NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
  ams_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  is_empty INTEGER NOT NULL DEFAULT 1,
  tray_uuid TEXT,
  spool_id INTEGER REFERENCES spools(id) ON DELETE SET NULL,
  binding_mode TEXT NOT NULL DEFAULT 'none'
    CHECK (binding_mode IN ('none', 'auto_rfid', 'manual')),
  raw_material TEXT DEFAULT '',
  raw_color_hex TEXT DEFAULT '',
  remain_pct INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (printer_id, ams_id, slot_id)
);

-- 6. 耗材重量变更流水（用于回溯打印扣减、称重校准与项目修改回补）
CREATE TABLE IF NOT EXISTS spool_weight_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spool_id INTEGER NOT NULL REFERENCES spools(id) ON DELETE CASCADE,
  delta_g REAL NOT NULL,
  after_weight_g REAL NOT NULL,
  reason TEXT NOT NULL,
  ref_job_id INTEGER,
  created_at TEXT NOT NULL
);

-- 7. 打印项目表（支持重命名、多盘合并）
CREATE TABLE IF NOT EXISTS print_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  cover_thumbnail TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 8. 单次打印记录表（Print Job，多盘归属于同一个 PrintProject）
CREATE TABLE IF NOT EXISTS print_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES print_projects(id) ON DELETE CASCADE,
  printer_id TEXT NOT NULL REFERENCES printers(id),
  dedup_key TEXT UNIQUE NOT NULL,
  plate_name TEXT NOT NULL,
  gcode_file TEXT DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('finished', 'failed', 'cancelled')),
  progress_pct INTEGER NOT NULL DEFAULT 100,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  usage_source TEXT NOT NULL DEFAULT '3mf'
    CHECK (usage_source IN ('3mf', 'ams_estimate', 'manual')),
  thumbnail TEXT,
  started_at TEXT,
  finished_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_print_jobs_project ON print_jobs(project_id);

-- 9. 单次打印的各卷耗材消耗明细
CREATE TABLE IF NOT EXISTS print_job_usages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES print_jobs(id) ON DELETE CASCADE,
  spool_id INTEGER REFERENCES spools(id) ON DELETE SET NULL,
  ams_id TEXT DEFAULT '',
  slot_id TEXT DEFAULT '',
  material_snapshot TEXT NOT NULL,
  color_hex_snapshot TEXT NOT NULL,
  planned_g REAL NOT NULL DEFAULT 0,
  used_g REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_job_usages_job ON print_job_usages(job_id);
CREATE INDEX IF NOT EXISTS idx_job_usages_spool ON print_job_usages(spool_id);
