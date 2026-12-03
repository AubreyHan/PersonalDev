# FilamentManager — ESXi 无状态边缘采集端部署指南

本目录（`FilamentManager/Release/`）用于归档 `edge-agent` 的最终 Docker 离线镜像包与部署脚本。

## 方式 A：在 ESXi Linux VM 上直接源码构建运行（推荐，最简单）

1. 将 `FilamentManager/edge-agent/` 复制到 ESXi 上的轻量 Linux VM（如 Ubuntu / Debian / Alpine）。
2. 复制配置模板并填入真实信息：
   ```bash
   cd edge-agent
   cp config.example.yaml config.yaml
   ```
   填写：
   - `cloud.base_url`：你部署好的 Cloudflare Worker 域名（如 `https://filament-manager.xxx.workers.dev`）
   - `cloud.api_token`：与 Cloudflare `INGEST_API_TOKEN` 一致
   - `printers[0]`：P3C 的 IP（`192.168.1.21`）、SN（`331L9A01B6B0709682`）与局域网访问码（`fd15b892`）
3. 一键启动无状态容器：
   ```bash
   docker compose up -d --build
   docker compose logs -f
   ```

## 方式 B：导出离线镜像包至 `Release/` 后导入 ESXi

在装有 Docker 的机器上执行：
```bash
bash FilamentManager/Release/build_release_tar.sh v1.0.0
```
产物将生成于 `FilamentManager/Release/filament-edge-agent-v1.0.0.tar.gz`，上传到 ESXi VM 后执行：
```bash
docker load -i filament-edge-agent-v1.0.0.tar.gz
docker compose up -d
```

## 运维特性
- **彻底无状态**：不挂载任何写卷，可随时 `docker compose down && docker compose up -d` 重建，连接恢复后自动发 `pushall` 全量快照对齐云端。
- **内存占用**：实测空闲运行 `< 60 MB`，Compose 已设 `mem_limit: 128m` 保护。
- **新机型排错**：若需核对拓竹 P3C 新固件原始字段，在 `config.yaml` 中将 `debug_dump_raw: true` 重启即可在日志查看首包完整 JSON。
