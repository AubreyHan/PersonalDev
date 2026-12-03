# FilamentManager — 拓竹 3D 打印耗材与打印项目管理系统

> **当前状态**：全栈已上线运行（Docs v1.8，P3C Swaptek 喷嘴端 `device.nozzle.info` `snow` 交叉校验过滤 AMS 3P 缓存残留 + 喷嘴解绑断料检测）。  
> **默认适配机型**：拓竹 Bambu Lab P3C + AMS 3P（7 槽位），动态兼容多台拓竹打印机、多台 AMS 及外挂料架。

---

## 项目概览

FilamentManager 是一套面向个人 3D 打印玩家的**两段式云边解耦**耗材与打印项目管理系统：

1. **边缘采集端（家用内网 · ESXi 轻量 Docker / VM，完全无状态）**
   - 连接内网拓竹打印机（局域网 MQTT `8883` + FTPS `990`），实时监听 AMS 耗材插拔、余量变化与打印任务完成事件。
   - 打印结束时自动从打印机拉取 `.3mf` 切片元数据（`slice_info.config`）与模型缩略图，无本地数据库，全部通过 HTTPS 幂等上报云端。
   - 预留 RFID 读卡器采集扩展点（硬件到货后再定具体硬件方案）。
2. **云端管理端（公网 · Cloudflare Workers + D1 一体化 PWA）**
   - 持久化存储全部耗材库存、AMS 实时位置、打印记录与打印项目汇总，免内网穿透，手机/电脑安装 PWA 随时秒开。
   - 支持拓竹官方 RFID 耗材全自动入库与归位，同时支持手工录入非拓竹耗材并在 AMS 槽位图上手工绑定。
   - 每次打印完毕自动生成打印项目汇总，支持**重命名**、**多盘一键合并**与**误合并拆出**。

---

## 文档导航

| 文档 | 核心内容 | 适用场景 |
| :--- | :--- | :--- |
| [PRD.md](./PRD.md) | 业务目标、核心功能规格、4 状态生命周期、验收标准与 Non-Goals | 对齐“做什么”与验收口径 |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | 云边整体架构图、数据流时序、单仓库目录结构与技术栈选型 | 对齐“怎么搭”与部署形态 |
| [SPEC.md](./SPEC.md) | D1 SQLite 数据库 DDL、状态机与幂等算法、完整 REST API 契约、异常处理 | 编码期的唯一详细设计基准 |
| [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) | Phase 1 ~ Phase 6 原子化 Vibe Coding 任务清单与验证命令 | 后续逐阶段直接喂给 AI 执行编码 |
| [ESXI_DEPLOYMENT_RUNBOOK.md](./ESXI_DEPLOYMENT_RUNBOOK.md) | 面向 ESXi / Linux VM 的无状态边缘端自动化部署与真机 P3C 联调手册 | 交给具备 ESXi 权限的 Agent 一键部署与排错 |

---

## 既有探索资产

- [`../probe_p3c_mqtt.py`](../probe_p3c_mqtt.py)：已完成的 P3C / AMS 3P 局域网 MQTT 命令行探测脚本（支持离线 `--self-test` 及真机原始报文抓取），后续可在 Phase 5 直接复用于真机联调与字段核验。

---

## 变更日志 (Changelog)

- **2026-12-04 (v1.8)**：针对拓竹 P3C + AMS 3P 无微动开关导致空槽保留旧 RFID 缓存的硬件特性，在 `edge-agent/src/mqtt_worker.py` 新增 **Swaptek 喷嘴端 `device.nozzle.info`（`snow`/`rfid`/`stat`）交叉校验**：自动识别 `snow=65023, rfid=0, stat=0` 已解绑通道并即时清除对应 AMS 3P 槽位缓存残留；同时新增打印中喷嘴解绑断料检测（`nozzle_unbound_runout`），补齐无 HMS 码静默换料/用完场景的即时结算。
- **2026-12-03 (v1.7)**：重构精准计量与终盘纠偏闭环（D1 迁移 `0004`）：
  1. 边缘端 `ftps_parser.py` 新增 `.3mf` 内 `plate_X.gcode` 逐层挤出长度积分解析（兼容相对/绝对挤出、`M620`/`T<n>` 多色换料），按 `slice_info.config` 总克数归一化；
  2. 边缘端 `mqtt_worker.py` 在打印中断料/换盘当下即结合精确 `layer_num` 算出前卷消耗克数并即时上报 `/api/ingest/filament-runout`，整盘完成时通过 `already_deducted` 标志避免重复扣减，同时多色失败任务也按精确层号计量；
  3. 云端终盘纠偏改为直接以累计真实消耗总量 $a$ 作为真实初始容量并顺序重算每次打印后余量，且强制校验 `spools.runout_confirmed = 1`（仅收到打印机真实用完信号后方可归零纠偏，防止人工误操作）。
- **2026-12-03 (v1.6)**：新增**打印项目回收站**（D1 迁移 `0003` 添加 `print_projects.deleted_at`）：删除项目或单盘只需简单二次确认，**不再退回已消耗耗材余量**；删除的项目移入回收站，支持 7 天内查看、恢复、彻底删除或清空，超 7 天由 Cloudflare Cron Trigger 与接口惰性清理双重自动永久删除。
- **2026-12-03 (v1.5)**：新增 `nominal_weight_g` 解耦出厂标称容量与入库初始容量；统一第 3 条（中途实测/手动称重）与第 4 条（终盘物理用完）走同一个反向回溯纠偏引擎，同步修正 `initial_weight_g` 与每次打印后余量且永不篡改打印用量；PWA 独立增设「已用完」页面，将物理用完耗材彻底移出现有库存页。
- **2026-12-03 (v1.4)**：新增**耗材负余量与断料终盘回溯纠偏功能**：允许余量扣穿 `0g` 显示负值记录超额使用；当设备打印中报断料（HMS / `print_error` / 自动续料耗尽）或在 PWA 手动触发终盘纠偏时，自动将库存置 `0g` 并按历次打印消耗反向倒推重算所有历史流水余量直至修正初始入库容量。
- **2026-12-03 (v1.3)**：针对跨设备旧耗材首次接入 P3C 被误记为 1000g 的痛点，新增「AMS 首次真实测算 (`<100%`) 自动纠偏 (`ams_init_sync`)」、「电子秤毛重去皮校准」与「一键确认满卷 (`confirm_weight`)」；前端卡片并列展示 `AMS 实时 %`；边缘端补充 5 分钟兜底 `pushall` 及 FTPS `subtask_name` 路径匹配。
- **2026-12-03 (v1.2)**：新增**打印机与 AMS 自定义命名**能力（引入 `ams_units` 表、`printers.name_customized` 与 `spools.loc_ams_id`），所有库存列表、AMS 看板与打印项目统计表格统一展示自定义易记名称而非序列号/原始编号，且边缘上报不会覆盖云端自定义名称。
- **2026-12-03 (v1.1)**：完成全套文档一致性与工程防坑审查并修订：统一 PBKDF2-SHA256 鉴权与网页改密流程；明确 D1 `db.batch()` 原子批处理约束；修复 `empty` 空盘未拔出状态震荡；`spools` 引入 `loc_printer_id` 防改名幽灵记录；完善打印机自动 Upsert、跨机移卷、`spool_code` 生成、`dedup_key` 稳定性、项目封面图自动刷新及核心 PWA API 详细 JSON 契约。
- **2026-12-03 (v1.0)**：完成 10 轮 `/grill-me` 深度架构对齐，定稿两段式架构（ESXi 无状态边缘端 + Cloudflare Workers/D1 全栈 PWA），新增打印项目耗材汇总、多盘合并与重命名需求，沉淀完整 `Docs/` 规范体系。
