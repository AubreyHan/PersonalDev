# FilamentManager — ESXi 无状态边缘采集端自动化部署手册 (Agent Runbook)

> **适用对象**：具备 ESXi / 家用内网 Linux VM 操作权限的 Antigravity Agent 或运维人员  
> **配套云端服务（已上线）**：`https://filament-manager.aubreyhan.workers.dev`  
> **代码目录**：`FilamentManager/edge-agent/`（彻底无状态，零本地数据库，随时可删建）

---

## 1. 部署目标与架构前提

本任务是将 `FilamentManager/edge-agent` 部署至家用内网（ESXi 上的轻量 Linux VM），使其作为**无状态采集代理**：
1. 通过局域网 **MQTT TLS (`8883`)** 实时监听拓竹 **P3C + AMS 3P**（动态兼容 7 槽位及多台打印机/多台 AMS），推送全量 AMS 快照与 30 秒心跳至 Cloudflare 云端。
2. 每次打印结束（含失败/取消）时，通过局域网 **隐式 FTPS (`990`)** 只读读取 `.3mf` 切片的 `Metadata/slice_info.config` 精确克数与压缩缩略图（`<= 20KB` WebP），幂等上报至 Cloudflare 云端。
3. **无状态保障**：不挂载任何持久化写卷；仅以只读方式挂载 `config.yaml`。

### 网络连通性前置要求
部署目标 VM 必须同时满足：
- **内网出站**：可访问拓竹 P3C `192.168.1.21` 的 TCP `8883`（MQTT TLS）与 TCP `990`（隐式 FTPS）。
- **公网出站**：可 HTTPS (`443`) 访问 `https://filament-manager.aubreyhan.workers.dev`。

---

## 2. 需准备的配置与文件清单

### 2.1 源码目录
待部署源码位于本仓库：`FilamentManager/edge-agent/`：
```text
edge-agent/
├── Dockerfile
├── docker-compose.yml
├── pyproject.toml
├── config.example.yaml
├── config.yaml          # 本地已预生成的真实配置（已被 .gitignore 忽略）
└── src/
    ├── main.py
    ├── config.py
    ├── cloud_client.py
    ├── ftps_parser.py
    └── mqtt_worker.py
```

### 2.2 配置文件 `config.yaml`
- **若当前机器可直接访问原工作区**：直接复用已预生成的 `FilamentManager/edge-agent/config.yaml`（内已填好线上地址、与 Cloudflare Secrets 匹配的 `api_token` 及 P3C 连接参数）。
- **若跨机部署无法读取上述 `.gitignore` 文件**：复制 `config.example.yaml` 为 `config.yaml` 并填入：

```yaml
cloud:
  base_url: "https://filament-manager.aubreyhan.workers.dev"
  api_token: "<填写 Cloudflare Worker Secret 中的 INGEST_API_TOKEN>"
  timeout_sec: 15
  max_retry_queue: 50

heartbeat_interval_sec: 30
# 首次联调拓竹 P3C 新机型可临时设为 true，确认 7 槽位解析正常后改回 false
debug_dump_raw: false

printers:
  - name: "P3C"
    model: "P3C"
    ip: "192.168.1.21"
    serial: "331L9A01B6B0709682"
    access_code: "<填写 P3C 局域网访问码>"
    ftps_enabled: true
    ftps_port: 990
```

> **安全提醒**：`config.yaml` 包含 `INGEST_API_TOKEN` 与打印机 `access_code`，**禁止提交到 Git**；在目标 VM 上建议 `chmod 600 config.yaml`。

---

## 3. 自动化部署执行步骤

### Step 1：前置网络连通性核验（在目标 ESXi Linux VM 上执行）

```bash
# 1. 验证云端 Worker 可达
curl -fsS https://filament-manager.aubreyhan.workers.dev/api/health
# 期望输出: {"ok":true,"service":"filament-manager","phase":4}

# 2. 验证与拓竹 P3C MQTT (8883) 及 FTPS (990) 连通
nc -zv -w 5 192.168.1.21 8883
nc -zv -w 5 192.168.1.21 990
```

> 若 `nc` 不可用，可用 Python 替代检测：
> ```bash
> python3 -c "import socket; [socket.create_connection(('192.168.1.21', p), 5).close() or print(p, 'OK') for p in (8883, 990)]"
> ```

---

### Step 2A：Docker Compose 部署（推荐，适用于已有 Docker 的 ESXi Linux VM）

1. **同步代码与配置到目标 VM**（例如目录 `/opt/filament-edge-agent`）：
   ```bash
   # 在本机执行（将 <VM_USER>@<VM_IP> 替换为目标 ESXi Linux VM 的 SSH 地址）
   ssh <VM_USER>@<VM_IP> "mkdir -p /opt/filament-edge-agent"
   rsync -avz --exclude '.venv' --exclude '__pycache__' --exclude '.pytest_cache' \
     FilamentManager/edge-agent/ <VM_USER>@<VM_IP>:/opt/filament-edge-agent/
   ssh <VM_USER>@<VM_IP> "chmod 600 /opt/filament-edge-agent/config.yaml"
   ```

2. **构建并启动无状态容器**（在目标 VM 上执行）：
   ```bash
   cd /opt/filament-edge-agent
   docker compose up -d --build
   ```

3. **确认容器运行状态与资源占用**：
   ```bash
   docker ps --filter name=filament-edge-agent
   docker stats --no-stream filament-edge-agent
   docker compose logs --tail=50
   ```
   - 预期容器状态为 `Up`，内存占用 `< 80 MiB`（Compose 已限额 `128m`），无写卷。

---

### Step 2B：若 ESXi 尚无 Docker VM（新建轻量 VM 或免 Docker 直接运行）

- **新建 ESXi 轻量 VM 建议规格**：
  - OS：Ubuntu Server 24.04 LTS / Debian 12 / Alpine Linux
  - 资源：`1 vCPU` / `512 MB ~ 1 GB RAM` / `8 GB Thin Provisioned`
  - 网络：绑定到与 `192.168.1.21` 互通的 LAN Port Group
- **若选择安装 Docker**：
  ```bash
  curl -fsSL https://get.docker.com | sh
  sudo usermod -aG docker $USER
  ```
  安装完成后执行 **Step 2A**。
- **若不想装 Docker（极简 `systemd` + `uv` 方案，内存 `< 45 MB`）**：
  ```bash
  cd /opt/filament-edge-agent
  # 确保安装 uv: curl -LsSf https://astral.sh/uv/install.sh | sh
  uv sync --no-dev

  sudo tee /etc/systemd/system/filament-edge-agent.service > /dev/null <<'EOF'
  [Unit]
  Description=FilamentManager Stateless Edge Agent
  After=network-online.target
  Wants=network-online.target

  [Service]
  Type=simple
  WorkingDirectory=/opt/filament-edge-agent
  Environment="PYTHONPATH=/opt/filament-edge-agent/src"
  Environment="AGENT_CONFIG_PATH=/opt/filament-edge-agent/config.yaml"
  ExecStart=/opt/filament-edge-agent/.venv/bin/python -m main
  Restart=always
  RestartSec=5

  [Install]
  WantedBy=multi-user.target
  EOF

  sudo systemctl daemon-reload
  sudo systemctl enable --now filament-edge-agent
  sudo journalctl -u filament-edge-agent -n 50 --no-pager
  ```

---

## 4. 真机联调与端到端验收清单

启动服务后，请按顺序执行以下 4 项验收：

### 4.1 边缘端日志检查
执行 `docker compose logs -f`（或 `journalctl -u filament-edge-agent -f`），应看到类似日志且无 `WARNING/ERROR`：
```text
[INFO] edge.main - 启动 FilamentManager 无状态边缘采集端，共监控 1 台打印机 -> https://filament-manager.aubreyhan.workers.dev
[INFO] edge.mqtt - [P3C] MQTT 已连接 (192.168.1.21:8883)
```

### 4.2 云端接口与 PWA 实时看板验收
1. 打开 `https://filament-manager.aubreyhan.workers.dev` 登录 PWA：
   - 进入 **「设备与设置」**：确认 `P3C` 状态为 **在线（绿点）**，最近心跳时间在 30 秒内，挂载的 AMS 单元显示为 `AMS 3P（7 槽）`（可在此原地重命名为易记名称，如「书房 P3C / 顶部 AMS 3P」）。
   - 进入 **「耗材库」**：展开顶部 **AMS 实时槽位看板**，确认当前插在 AMS 3P 内的拓竹官方 RFID 耗材已自动入库，编号为 `SP-001` 起，位置为 `P3C / AMS 3P / 槽位 X`，状态为 `使用中`。
2. （可选）实机插拔测试：
   - 从 AMS 3P 拔出一卷耗材，10 秒内刷新 PWA：该卷位置自动变为 **`无 / 无 / 无`**，状态变为 **`已拆封`**。
   - 重新插回任意槽位并插线触发 RFID 扫描：位置自动更新为新槽位，状态变回 **`使用中`**，不产生重复记录。

### 4.3 拓竹 P3C 新机型固件字段核验（如未看到槽位时必做）
由于 **拓竹 P3C（2026-11 发布）** 为新机型，如果日志显示 `MQTT 已连接` 但云端未出现 AMS 槽位或槽位数不对，请执行以下诊断：
1. 在 `config.yaml` 中将 `debug_dump_raw: true` 并重启容器：
   ```bash
   docker compose restart && docker compose logs -f | grep "DEBUG_DUMP_RAW"
   ```
   *(或在 VM 上直接运行随仓附带的 `uv run probe_p3c_mqtt.py --ip 192.168.1.21 --serial 331L9A01B6B0709682 --access-code <访问码> --once` 抓取完整 `p3c_raw_report.json`。)*
2. 检查原始 JSON 中 `print.ams`、`print.vir_slot`、`print.ams_mapping` 的实际字段路径；如有差异，按实际字段微调 `edge-agent/src/mqtt_worker.py` 中的 `extract_ams_payload()` 与 `_slot_index_lookup()`，重新运行 `uv run pytest` 确认通过后再 `docker compose up -d --build`。
3. 核验完成后务必将 `debug_dump_raw` 改回 `false`。

### 4.4 异常与故障速查表

| 现象 | 常见原因 | 处理方式 |
| :--- | :--- | :--- |
| `No route to host` / 连接超时 | VM 所在网段与 `192.168.1.21` 不通，或 P3C 关机/IP 变更 | 检查 ESXi Port Group VLAN、P3C 屏幕当前 IP，并确认 `network_mode: host` 生效 |
| `MQTT 鉴权/连接失败: rc=5` / `Not authorized` | `access_code` 错误或打印机重置过访问码 | 在 P3C 屏幕 `设置 → 网络` 核对 8 位访问码并更新 `config.yaml` |
| 日志报 `ams-snapshot 上报失败: 401` | `config.yaml` 的 `cloud.api_token` 与 Cloudflare Secret 不一致 | 核对 `INGEST_API_TOKEN`（如需重置，在 `cloud-app` 执行 `npx wrangler secret put INGEST_API_TOKEN` 并同步修改 `config.yaml`） |
| 日志报 `ams-snapshot 上报失败: 403` | 请求被 Cloudflare WAF 策略拦截 | 确认使用的是最新版 `cloud_client.py`（已内置 `User-Agent: FilamentManager-EdgeAgent/1.0`），并在 CF 控制台检查安全事件 |
| 打印完成但 `usage_source = ams_estimate` | FTPS 990 端口拉取 `.3mf` 失败（如云端任务未缓存或端口不通） | 查看 PWA「设备与设置」里的 `采集诊断告警` 详情；系统已自动降级为 `remain%` 估算并在 PWA 支持手动修正克数 |

---

## 5. 后续更新与运维命令

```bash
# 更新代码后重建无状态容器（零数据丢失，重启后自动 pushall 同步云端）
cd /opt/filament-edge-agent
docker compose up -d --build

# 查看最近日志
docker compose logs -n 100 --no-pager

# 彻底重建
docker compose down && docker compose up -d
```
