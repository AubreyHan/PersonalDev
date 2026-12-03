# 技术架构设计 (ARCHITECTURE) — FilamentManager

> **版本**：v1.2  
> **日期**：2026-12-03

---

## 1. 整体架构设计

系统采用**两段式云边解耦架构**：
- **内网边缘采集端（ESXi Docker / 轻量 VM）**：完全无状态（无本地数据库、无磁盘持久化状态），负责与局域网拓竹打印机（P3C + AMS 3P）通信，将 AMS 全量快照、打印任务完成数据（含 `.3mf` 解析用量与压缩缩略图）及设备心跳通过 HTTPS 幂等推送至云端。
- **公网云端管理端（Cloudflare Workers + D1）**：全栈一体化部署，负责全部数据持久化、状态机计算、鉴权及 PWA 前端静态资源托管。

```mermaid
flowchart LR
  subgraph HomeLAN["家用内网 (192.168.1.x)"]
    P3C["拓竹 P3C + AMS 3P\n(MQTT TLS:8883 / FTPS:990)"]
    Reader["(Phase 2 预留)\nRFID 读卡器"]
    Edge["ESXi 轻量 Docker 容器\nedge-agent (Python · 无状态)\n- MQTT 监听 & 心跳\n- FTPS 读取 .3mf & 压缩缩略图\n- HTTPS 重试队列(内存)"]
    P3C -- "MQTT report / pushall" --> Edge
    P3C -- "FTPS 只读下载 .3mf" --> Edge
    Reader -. "Phase 2 扩展" .-> Edge
  end

  subgraph Cloudflare["公网 · Cloudflare Edge"]
    Worker["Cloudflare Worker (Hono + TypeScript)\n- /api/ingest/* (Bearer Token)\n- /api/auth/* & /api/* (Cookie JWT)\n- Workers Static Assets (PWA)"]
    D1[("Cloudflare D1\n(SQLite 持久化数据库)")]
    Worker <--> D1
  end

  subgraph Client["随时随地访问"]
    PWA["手机 / 电脑浏览器 (PWA)\nReact + Vite + Tailwind\n- 耗材库 & AMS 3P 槽位图\n- 非拓竹录入 & 槽位绑定\n- 打印项目合并与重命名"]
  end

  Edge -- "HTTPS POST (Bearer Token)\n全量快照 / 打印报告 / 心跳" --> Worker
  PWA -- "HTTPS (HttpOnly Cookie)" --> Worker
```

---

## 2. 核心数据流时序

### 2.1 AMS 槽位全量快照幂等同步流

```mermaid
sequenceDiagram
  participant P3C as 拓竹 P3C (AMS 3P)
  participant Edge as ESXi edge-agent (无状态)
  participant Worker as Cloudflare Worker
  participant D1 as Cloudflare D1

  Edge->>P3C: MQTT TLS 连接 & 发送 pushall
  P3C-->>Edge: report JSON (ams.ams[0].tray[0..6])
  Note over Edge: 计算槽位签名，仅变化或定时心跳时上报
  Edge->>Worker: POST /api/ingest/ams-snapshot (Bearer Token)
  Worker->>D1: 自动 Upsert 打印机并读取该机在机耗材与槽位状态
  loop 计算本次快照 Diff（空盘 empty 不自动复活；跨机移卷清旧机槽位）
    alt 官方 RFID (非全零 tray_uuid)
      Worker->>D1: 无则新建 / 非 empty 则更新位置与状态(->in_use)
    else 无 RFID 有料槽位
      Worker->>D1: 保留已手动绑定的非拓竹耗材关系，更新槽位材质/色值展示
    else 空槽
      Worker->>D1: 若该槽原绑定耗材，解绑并设位置=无/无/无、状态=opened
    end
  end
  Worker->>D1: D1 db.batch() 原子执行写入：将原登记在本机(loc_printer_id)但未在快照中的耗材归位 无/无/无 & opened，更新心跳
  Worker-->>Edge: 200 OK (同步摘要)
```

### 2.2 打印完毕自动汇总与余量扣减流

```mermaid
sequenceDiagram
  participant P3C as 拓竹 P3C
  participant Edge as ESXi edge-agent
  participant Worker as Cloudflare Worker
  participant D1 as Cloudflare D1

  P3C-->>Edge: MQTT gcode_state: RUNNING (记录开始时间、gcode_file、当前 AMS 映射)
  P3C-->>Edge: MQTT gcode_state: FINISH / FAILED (含 mc_percent)
  Edge->>P3C: FTPS (990) 只读读取对应 .3mf (提取 slice_info.config & plate_N.png)
  Note over Edge: 解析各槽位 used_g；Pillow 压缩缩略图至 256x256 WebP/JPEG (<=20KB)<br/>若 FTPS 失败则标记 fallback 并带出打印前后 remain% 差值
  Edge->>Worker: POST /api/ingest/print-job (幂等 job_dedup_key)
  Worker->>D1: 校验 dedup_key 防重 -> 创建 PrintProject + PrintJob + Usage 明细
  Worker->>D1: 按各槽位关联的 spool_id 扣减 remaining_weight_g 并写重量流水
  Worker-->>Edge: 201 Created (project_id, job_id)
```

---

## 3. 技术选型与理由

| 模块 | 选型 | 版本约束 | 选型理由 |
| :--- | :--- | :--- | :--- |
| **云端运行环境** | Cloudflare Workers (Static Assets) | Wrangler `>= 4.x` | 全球边缘免运维、免内网穿透、单项目同时托管 API 与 PWA 静态资源，个人免费额度充裕 |
| **云端 Web 框架** | Hono + TypeScript + Zod | `hono >= 4.7`, `zod >= 3.24` | 专为 Cloudflare Workers 打造的极轻框架，类型安全、中间件清晰、冷启动近乎零开销 |
| **云端数据库** | Cloudflare D1 (SQLite) | 原生 SQL Migrations + `db.batch()` | 关系型数据库天然适合 `Spool ↔ PrintJob ↔ PrintProject` 多对多关联，通过 D1 原生 `db.batch()` 保证多表原子性（严禁手写 `BEGIN/COMMIT`）；免费 5GB 足够存数万条记录与压缩缩略图 |
| **前端 PWA** | React + Vite + Tailwind CSS + `vite-plugin-pwa` | React `19`, Vite `6`, Tailwind `v4` | 组件化开发高效，响应式移动端体验好，一键生成 Web App Manifest 与 Service Worker 实现类原生 PWA 安装 |
| **边缘采集端** | Python + `paho-mqtt` + `httpx` + `Pillow` + `PyYAML` | Python `3.12`, `paho-mqtt >= 2.1` | 拓竹社区 MQTT / FTPS 实践最成熟，易解析 `.3mf` Zip/XML 与压缩图片；零本地存储 |
| **边缘部署形态** | Docker + Docker Compose | `python:3.12-slim` | 内存占用 < 60MB，在 ESXi 任意轻量 Linux VM（如 Alpine / Ubuntu / Debian）一键启动、自动重启 |

---

## 4. 工程目录结构

项目采用单仓库（Monorepo）组织在 `FilamentManager/` 目录下：

```text
FilamentManager/
├── Docs/                          # 项目规范文档（本目录）
│   ├── README.md
│   ├── PRD.md
│   ├── ARCHITECTURE.md
│   ├── SPEC.md
│   └── IMPLEMENTATION_PLAN.md
├── Release/                       # 最终打包交付产物归档目录（离线 Docker 镜像 tar / 部署包等）
├── cloud-app/                     # Cloudflare Workers + D1 + PWA 全栈应用
│   ├── package.json
│   ├── wrangler.toml              # Workers + D1 + Assets 绑定配置
│   ├── tsconfig.json
│   ├── migrations/                # D1 SQL 数据库迁移脚本
│   │   └── 0001_initial_schema.sql
│   ├── worker/                    # Cloudflare Worker 后端源码
│   │   ├── index.ts               # Hono 路由入口
│   │   ├── types.ts               # Env 绑定与领域类型
│   │   ├── middleware/
│   │   │   └── auth.ts            # Cookie JWT 鉴权 & Bearer Token 校验
│   │   ├── routes/
│   │   │   ├── auth.ts            # 登录 / 登出 / 改密
│   │   │   ├── ingest.ts          # /api/ingest/* (ams-snapshot, print-job, heartbeat, rfid-scan)
│   │   │   ├── spools.ts          # 耗材 CRUD、余量校准、状态切换
│   │   │   ├── printers.ts        # 打印机/AMS 命名管理、实时槽位与非拓竹手动绑定
│   │   │   └── projects.ts        # 打印项目列表、重命名、合并、拆出、单盘修正
│   │   └── services/
│   │       ├── amsSync.ts         # AMS 全量快照幂等 Diff 引擎
│   │       ├── jobIngest.ts       # 打印任务幂等落库与账本扣减引擎
│   │       └── projectMerge.ts    # 打印项目合并与拆出事务逻辑
│   ├── web/                       # React + Vite + Tailwind PWA 前端
│   │   ├── index.html
│   │   ├── vite.config.ts
│   │   └── src/
│   │       ├── main.tsx
│   │       ├── App.tsx
│   │       ├── api/               # 类型化 API 客户端
│   │       ├── constants/
│   │       │   └── presets.ts     # 内置常见材质/温度/空盘重静态预设
│   │       ├── components/        # 通用组件（色块、槽位卡片、弹窗等）
│   │       └── pages/
│   │           ├── LoginPage.tsx
│   │           ├── SpoolsPage.tsx     # 耗材库存 + AMS 3P 实时槽位看板
│   │           ├── ProjectsPage.tsx   # 打印项目汇总、合并与重命名
│   │           └── SettingsPage.tsx   # 设备心跳状态、打印机/AMS 命名与系统设置
│   └── tests/                     # Worker 单元测试与集成测试 (Vitest)
├── edge-agent/                    # ESXi 无状态边缘采集端 (Python Docker)
│   ├── pyproject.toml
│   ├── Dockerfile
│   ├── docker-compose.yml
│   ├── config.example.yaml        # 多打印机 + Cloudflare 上报配置模板
│   ├── src/
│   │   ├── main.py                # 入口与多打印机并发调度
│   │   ├── config.py              # 配置加载与校验
│   │   ├── mqtt_worker.py         # 单台拓竹打印机 MQTT 监听与状态跟踪
│   │   ├── ftps_parser.py         # 局域网 FTPS 拉取 .3mf 解析 slice_info.config & 缩略图
│   │   └── cloud_client.py        # 带指数退避重试的 HTTPS 上报客户端
│   └── tests/                     # pytest 单元测试（含 P3C 7 槽位与 .3mf 模拟夹具）
├── probe_p3c_mqtt.py              # 既有独立真机 MQTT 探测脚本
└── .gitignore
```

---

## 5. 安全性与可靠性考量

1. **凭证隔离**：
   - 打印机局域网 `Access Code` 仅保存在家用 ESXi 的 `edge-agent` 配置中，**绝不上传至 Cloudflare**。
   - 初始管理员密码 `ADMIN_PASSWORD`、JWT 签名密钥 `JWT_SECRET` 与采集端密钥 `INGEST_API_TOKEN` 均通过 `wrangler secret put` 注入，绝不写入代码仓库；用户在 PWA 修改密码后，以 Web Crypto `PBKDF2-SHA256` 哈希覆盖写入 D1 `app_config`，登录优先校验 D1 哈希。
2. **边缘断网容错**：
   - `edge-agent` 维护一个小型**内存级重试队列**（如最多 50 条待上报事件，指数退避重试），外网短暂抖动几分钟内不丢打印记录；容器重启则通过下次 `pushall` 立即以全量快照自愈 AMS 状态。
3. **无状态构建与交付**：
   - `cloud-app` 通过 `npx wrangler deploy` 直接发布至 Cloudflare；
   - `edge-agent` 支持在 ESXi 上直接 `docker compose up -d --build`，亦支持构建离线镜像包并归档至 `FilamentManager/Release/filament-edge-agent-<version>.tar.gz`。
