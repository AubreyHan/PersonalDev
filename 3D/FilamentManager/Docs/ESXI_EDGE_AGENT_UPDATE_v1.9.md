# FilamentManager Edge-Agent v1.9 更新执行单（供 ESXi 侧 Agent 直接读取执行）

> **更新目标**：升级 ESXi 宿主机上运行的 `FilamentManager/edge-agent` 容器至 **v1.9**  
> **本次核心升级内容（完整包含 v1.7 + v1.8 + v1.9 全部能力）**：
> 1. **跨帧喷嘴解绑记忆（`_nozzle_last_bound` + 增量字段合并）**：逐字段合并 `device.nozzle.info` 增量报文并持久记录每个喷嘴通道上一次绑定槽位，彻底解决 P3C「第 1 帧先推 `snow=65023`、第 2 帧才推 `rfid=0, stat=0`」两帧分包导致的 `nozzle_unbound_runout` 漏判；同时待机状态下人工取料解绑仅记录日志、不误报断料。
> 2. **拓宽 `print_error` / `hms` 断料码与 `tray_now=255` 回退定位**：新增识别 `07xx2000`、`12xx8001`、`12xx8011`、`03008003`、`03008007` 等断料告警码，兼容 `tray_now=255` 与 `snow>=256` 编码，按「刚变空当前槽 -> 刚解绑喷嘴 -> 刚变空活跃槽 -> `prev_tray_now` -> 单卷映射」回退锁定真实用尽耗材。
> 3. **纳入 `PREPARE` 状态 + 跨色人工续打与暂停抽盘兜底**：新增跨色/跨材质续打耗尽识别（`cross_color_handover_exhausted`）及 `PAUSE`/`PREPARE` 下活跃槽位被抽空识别（`paused_slot_emptied_runout`），同时保持 `RUNNING` 下多帧同色 `auto_refill_exhausted` 时序不受干扰。
> 4. **保存 `initial_ams_mapping` 并反向追溯接替链**：当断料后人工指定其他槽位继续打印且固件改写 `ams_mapping` 时，保留初始映射与换盘分段，整盘结束时按前卷已结算（`already_deducted: true`）+ 接替卷仅扣剩余段拆账，杜绝把整盘克数重复全额扣在接替卷头上。
> 5. **增强诊断日志**：打印期间收到未归类 `print_error` / `hms` 告警或待机喷嘴解绑时按会话去重打印 `INFO` 诊断日志，便于后续排查固件报文差异。
>
> **安全说明**：本次更新仅涉及只读旁路监听容器，**不会中断正在进行的打印任务**；请务必**保持现有 `config.yaml` 与 `docker-compose.yml` 不变**。

---

## 执行步骤（请按顺序执行）

1. **定位 ESXi 上现有的 `edge-agent` 目录**（包含 `docker-compose.yml`、`config.yaml` 和 `src/` 目录，通常位于宿主机或 Linux VM 的 `FilamentManager/edge-agent` 或 `/opt/filament-edge-agent`）。
2. **（可选，建议先导出案发时段日志留存核对）**查看今天 `2026-12-10 11:45–12:00 (UTC+8)` 槽位 4（`SP-032`）用光取盘期间的原始容器日志：
   ```bash
   docker compose logs --since 2026-12-10T03:45:00Z --until 2026-12-10T04:00:00Z
   ```
3. **完整覆盖以下两个文件**（使用本文档第 2、3 节的完整源码，保留末尾换行，**不要修改 `config.yaml` 或 `docker-compose.yml`**）：
   - `src/ftps_parser.py`（SHA-256: `f58ea5be3268a929266053977102e34225adb14de0367dbc5d7a38c9cb0c4bc3`）
   - `src/mqtt_worker.py`（SHA-256: `930eeacd80f31b459f8ca13e467083c3c4bd527ef8f6cda35798153d3557ce4d`）
4. **校验语法与文件完整性**：
   ```bash
   python3 -m py_compile src/ftps_parser.py src/mqtt_worker.py
   sha256sum src/ftps_parser.py src/mqtt_worker.py
   ```
   确认语法无误且与上方 SHA-256 一致。
5. **重新构建并重启 Docker 容器**：
   ```bash
   docker compose up -d --build
   ```
6. **核验运行日志**：
   ```bash
   docker compose ps
   docker compose logs --tail=50
   ```
   确认日志出现：
   - `MQTT 已连接 (192.168.1.21:8883)`
   - 无 Python 报错，首包 `pushall` 同步与云端心跳上报正常。

---

## 文件 1：`src/ftps_parser.py`

> 完整替换 `edge-agent/src/ftps_parser.py`，SHA-256: `f58ea5be3268a929266053977102e34225adb14de0367dbc5d7a38c9cb0c4bc3`

````python
from __future__ import annotations

import base64
import ftplib
import io
import logging
import re
import socket
import ssl
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Any

from PIL import Image

logger = logging.getLogger("edge.ftps")

MAX_THUMBNAIL_BYTES = 20 * 1024  # 20 KB 硬上限


@dataclass
class ParsedFilamentUsage:
    filament_index: int  # 1-based XML id
    material: str
    color_hex: str
    used_g: float
    used_m: float


@dataclass
class Parsed3mfResult:
    plate_index: int
    plate_name: str
    usages: list[ParsedFilamentUsage]
    thumbnail_data_url: str | None
    layer_extrusions: dict[int, dict[int, float]] = field(default_factory=dict)
    total_layers: int = 0

    @property
    def has_gcode_layers(self) -> bool:
        return self.total_layers > 0 and any(bool(v) for v in self.layer_extrusions.values())

    def get_usage(self, filament_index: int) -> ParsedFilamentUsage | None:
        for u in self.usages:
            if u.filament_index == filament_index:
                return u
        return None

    def _cum_extrusion_at(self, filament_index: int, layer: int) -> float:
        by_layer = self.layer_extrusions.get(filament_index)
        if not by_layer or layer <= 0:
            return 0.0
        val = 0.0
        for ly, cum_e in by_layer.items():
            if ly <= layer:
                val = cum_e
            else:
                break
        return val

    def _total_extrusion(self, filament_index: int) -> float:
        by_layer = self.layer_extrusions.get(filament_index)
        if not by_layer:
            return 0.0
        return next(reversed(by_layer.values()))

    def grams_for_layer_range(
        self,
        filament_index: int,
        start_layer_exclusive: int = 0,
        end_layer_inclusive: int | None = None,
        fallback_start_pct: int = 0,
        fallback_end_pct: int = 100,
    ) -> float:
        """
        基于 .3mf 内 plate_X.gcode 的逐层挤出长度积分 + slice_info.config 总克数校准，
        计算指定耗材在 (start_layer_exclusive, end_layer_inclusive] 层区间的精确消耗克数。
        若 .3mf 缺失 G-code 或该耗材无逐层记录，则平滑降级为按进度百分比区间估算。
        """
        usage = self.get_usage(filament_index)
        if usage is None or usage.used_g <= 0:
            return 0.0

        total_e = self._total_extrusion(filament_index)
        if self.has_gcode_layers and total_e > 0:
            e_start = self._cum_extrusion_at(filament_index, start_layer_exclusive) if start_layer_exclusive > 0 else 0.0
            e_end = total_e if end_layer_inclusive is None else self._cum_extrusion_at(filament_index, end_layer_inclusive)
            delta_e = max(0.0, e_end - e_start)
            return round(usage.used_g * (delta_e / total_e), 2)

        pct_span = max(0, min(100, fallback_end_pct) - max(0, fallback_start_pct))
        return round(usage.used_g * (pct_span / 100.0), 2)


_RE_LAYER_COUNT = re.compile(r";\s*layer\s+num/total_layer_count\s*:\s*(\d+)\s*/\s*(\d+)", re.IGNORECASE)
_RE_M620 = re.compile(r"^M620\s+S(\d+)", re.IGNORECASE)
_RE_TOOL = re.compile(r"^T(\d+)(?:\s|$)")
_RE_MOVE_E = re.compile(r"^G[0123]\b.*\bE([+-]?\d+(?:\.\d+)?)", re.IGNORECASE)
_RE_G92_E = re.compile(r"^G92\b.*\bE([+-]?\d+(?:\.\d+)?)", re.IGNORECASE)


def parse_gcode_layer_extrusions(
    gcode_text: str,
    default_filament_index: int = 1,
) -> tuple[dict[int, dict[int, float]], int]:
    """
    解析拓竹切片 G-code（Metadata/plate_X.gcode），按层累计每种耗材的净挤出毫米数：
    - 兼容相对挤出 M83（拓竹默认）与绝对挤出 M82 + G92 E 重置；
    - 兼容 ; layer num/total_layer_count: N/Total 与 ; CHANGE_LAYER 层边界标记；
    - 兼容 M620 S<n>[A] 与 T<n> 多色换料指令（忽略 255 退料与 1000 冲刷伪工具号）。
    返回 (cumulative_e_by_filament_and_layer, total_layers)。
    """
    relative_e = True
    abs_e = 0.0
    active_filament = max(1, default_filament_index)
    current_layer = 0
    total_layers = 0
    pending_change_layer = False

    running_e: dict[int, float] = {}
    layer_cum: dict[int, dict[int, float]] = {}

    def snapshot_layer(layer_no: int) -> None:
        if layer_no <= 0:
            return
        for f_idx, val in running_e.items():
            by_ly = layer_cum.setdefault(f_idx, {})
            prev_val = next(reversed(by_ly.values()), 0.0) if by_ly else 0.0
            # 单调非减，抵消回抽瞬间负值波动
            by_ly[layer_no] = round(max(prev_val, val), 5)

    for raw_line in gcode_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        if line.startswith(";"):
            m_lc = _RE_LAYER_COUNT.match(line)
            if m_lc:
                new_layer = int(m_lc.group(1))
                total_layers = max(total_layers, int(m_lc.group(2)), new_layer)
                if current_layer > 0 and new_layer > current_layer:
                    snapshot_layer(current_layer)
                current_layer = new_layer
                pending_change_layer = False
            elif line.upper().startswith("; CHANGE_LAYER"):
                if pending_change_layer:
                    snapshot_layer(current_layer)
                    current_layer += 1
                    total_layers = max(total_layers, current_layer)
                pending_change_layer = True
            continue

        if pending_change_layer:
            if current_layer > 0:
                snapshot_layer(current_layer)
            current_layer += 1
            total_layers = max(total_layers, current_layer)
            pending_change_layer = False

        # 去掉行尾注释
        semi = line.find(";")
        cmd = line[:semi].strip() if semi != -1 else line
        if not cmd:
            continue

        upper_prefix = cmd[:4].upper()
        if upper_prefix.startswith("M83"):
            relative_e = True
            continue
        if upper_prefix.startswith("M82"):
            relative_e = False
            continue

        if upper_prefix.startswith("G92"):
            m_g92 = _RE_G92_E.match(cmd)
            if m_g92:
                abs_e = float(m_g92.group(1))
            continue

        if upper_prefix.startswith("M620"):
            m_620 = _RE_M620.match(cmd)
            if m_620:
                slot_idx = int(m_620.group(1))
                if 0 <= slot_idx < 64:
                    active_filament = slot_idx + 1
            continue

        if cmd[0] in ("T", "t"):
            m_t = _RE_TOOL.match(cmd)
            if m_t:
                slot_idx = int(m_t.group(1))
                if 0 <= slot_idx < 64:
                    active_filament = slot_idx + 1
            continue

        if cmd[0] in ("G", "g"):
            m_e = _RE_MOVE_E.match(cmd)
            if m_e:
                e_val = float(m_e.group(1))
                if relative_e:
                    delta_e = e_val
                else:
                    delta_e = e_val - abs_e
                    abs_e = e_val
                running_e[active_filament] = running_e.get(active_filament, 0.0) + delta_e

    if pending_change_layer:
        if current_layer > 0:
            snapshot_layer(current_layer)
        current_layer += 1
        total_layers = max(total_layers, current_layer)

    final_layer = max(current_layer, total_layers, 1 if running_e else 0)
    if final_layer > 0:
        snapshot_layer(final_layer)
        total_layers = max(total_layers, final_layer)

    return layer_cum, total_layers


class ImplicitFTPTLS(ftplib.FTP_TLS):
    """
    适配拓竹打印机局域网隐式 FTPS (Port 990)：
    1) 建立 TCP 后立刻包裹 TLS；
    2) 数据通道复用控制通道 TLS Session（解决拓竹报 425 TLS session reuse 错误）。
    """

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        kwargs.setdefault("context", ctx)
        super().__init__(*args, **kwargs)
        self._sock: socket.socket | None = None

    def connect(
        self,
        host: str = "",
        port: int = 990,
        timeout: float = -999,
        source_address: tuple[str, int] | None = None,
    ) -> str:
        if host:
            self.host = host
        if port > 0:
            self.port = port
        if timeout != -999:
            self.timeout = timeout
        if source_address is not None:
            self.source_address = source_address
        self.af = socket.AF_INET
        raw_sock = socket.create_connection((self.host, self.port), self.timeout, source_address=self.source_address)
        self.sock = self.context.wrap_socket(raw_sock, server_hostname=self.host)
        self.file = self.sock.makefile("r", encoding=self.encoding)
        self.welcome = self.getresp()
        return self.welcome

    def ntransfercmd(self, cmd: str, rest: int | None = None):
        conn, size = ftplib.FTP.ntransfercmd(self, cmd, rest)
        if self._prot_p:
            session = getattr(self.sock, "session", None)
            conn = self.context.wrap_socket(conn, server_hostname=self.host, session=session)
        return conn, size


def compress_thumbnail_to_webp_data_url(
    png_bytes: bytes,
    max_bytes: int = MAX_THUMBNAIL_BYTES,
) -> str | None:
    """将 .3mf 内的 plate PNG 等比缩放并压缩为 <= 20KB 的 WebP Data URL。"""
    try:
        img = Image.open(io.BytesIO(png_bytes))
        if img.mode not in ("RGB", "RGBA"):
            img = img.convert("RGBA")

        for max_side, quality in ((256, 75), (256, 55), (256, 40), (192, 50), (160, 40), (128, 35)):
            copy_img = img.copy()
            copy_img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            copy_img.save(buf, format="WEBP", quality=quality, method=6)
            data = buf.getvalue()
            if len(data) <= max_bytes:
                b64 = base64.b64encode(data).decode("ascii")
                return f"data:image/webp;base64,{b64}"

        # 极端兜底：96px 灰度/低质 WebP
        tiny = img.copy()
        tiny.thumbnail((96, 96), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        tiny.save(buf, format="WEBP", quality=25)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return f"data:image/webp;base64,{b64}"
    except Exception as exc:
        logger.warning("缩略图压缩失败: %s", exc)
        return None


def _detect_plate_index(gcode_file: str | None) -> int:
    if not gcode_file:
        return 1
    match = re.search(r"plate[_-]?(\d+)", gcode_file, re.IGNORECASE)
    if match:
        return max(1, int(match.group(1)))
    return 1


def _normalize_hex(raw: str | None) -> str:
    cleaned = (raw or "").strip().lstrip("#").upper()
    if re.fullmatch(r"[0-9A-F]{6}", cleaned):
        return f"{cleaned}FF"
    if re.fullmatch(r"[0-9A-F]{8}", cleaned):
        return cleaned
    return "CCCCCCFF"


def parse_3mf_bytes(
    data: bytes,
    gcode_file: str | None = None,
    fallback_plate_name: str = "",
) -> Parsed3mfResult:
    """从 .3mf Zip 二进制中解析 slice_info.config 精确克数与对应 plate 缩略图。"""
    target_plate_idx = _detect_plate_index(gcode_file)

    with zipfile.ZipFile(io.BytesIO(data), "r") as zf:
        names = set(zf.namelist())
        slice_info_name = None
        for cand in ("Metadata/slice_info.config", "metadata/slice_info.config"):
            if cand in names:
                slice_info_name = cand
                break

        usages: list[ParsedFilamentUsage] = []
        chosen_plate_idx = target_plate_idx
        plate_name = fallback_plate_name

        if slice_info_name:
            xml_bytes = zf.read(slice_info_name)
            root = ET.fromstring(xml_bytes)
            plates = root.findall(".//plate")

            selected_plate = None
            for pl in plates:
                idx_meta = pl.find("./metadata[@key='index']")
                idx_val = int(idx_meta.attrib["value"]) if idx_meta is not None and idx_meta.attrib.get("value", "").isdigit() else None
                if idx_val == target_plate_idx:
                    selected_plate = pl
                    chosen_plate_idx = idx_val
                    break

            if selected_plate is None and plates:
                selected_plate = plates[0]
                idx_meta = selected_plate.find("./metadata[@key='index']")
                if idx_meta is not None and idx_meta.attrib.get("value", "").isdigit():
                    chosen_plate_idx = int(idx_meta.attrib["value"])

            if selected_plate is not None:
                name_meta = selected_plate.find("./metadata[@key='name']")
                if name_meta is not None and name_meta.attrib.get("value"):
                    plate_name = name_meta.attrib["value"].strip()

                for fil in selected_plate.findall("./filament"):
                    used_g_raw = fil.attrib.get("used_g", "0")
                    used_m_raw = fil.attrib.get("used_m", "0")
                    try:
                        used_g = round(float(used_g_raw), 2)
                    except ValueError:
                        used_g = 0.0
                    try:
                        used_m = round(float(used_m_raw), 2)
                    except ValueError:
                        used_m = 0.0
                    if used_g <= 0:
                        continue

                    fil_id_str = fil.attrib.get("id", "1")
                    fil_idx = int(fil_id_str) if fil_id_str.isdigit() else 1
                    usages.append(
                        ParsedFilamentUsage(
                            filament_index=fil_idx,
                            material=(fil.attrib.get("type") or "Unknown").strip(),
                            color_hex=_normalize_hex(fil.attrib.get("color")),
                            used_g=used_g,
                            used_m=used_m,
                        )
                    )

        # 提取对应 plate 缩略图
        thumb_candidates = [
            f"Metadata/plate_{chosen_plate_idx}.png",
            f"Metadata/plate_{target_plate_idx}.png",
            "Metadata/plate_1.png",
        ]
        thumb_bytes: bytes | None = None
        for cand in thumb_candidates:
            if cand in names:
                thumb_bytes = zf.read(cand)
                break
        if thumb_bytes is None:
            for n in sorted(names):
                if re.match(r"Metadata/plate_\d+\.png$", n, re.IGNORECASE):
                    thumb_bytes = zf.read(n)
                    break

        thumb_url = compress_thumbnail_to_webp_data_url(thumb_bytes) if thumb_bytes else None

        # 解析对应 plate 的 G-code 逐层挤出长度（用于中途换盘/多色失败的精确克数拆分）
        gcode_candidates = [
            f"Metadata/plate_{chosen_plate_idx}.gcode",
            f"Metadata/plate_{target_plate_idx}.gcode",
            "Metadata/plate_1.gcode",
        ]
        gcode_bytes: bytes | None = None
        for cand in gcode_candidates:
            if cand in names:
                gcode_bytes = zf.read(cand)
                break
        if gcode_bytes is None:
            for n in sorted(names):
                if re.match(r"Metadata/plate_\d+\.gcode$", n, re.IGNORECASE):
                    gcode_bytes = zf.read(n)
                    break

        layer_extrusions: dict[int, dict[int, float]] = {}
        total_layers = 0
        if gcode_bytes:
            default_fil = usages[0].filament_index if usages else 1
            try:
                layer_extrusions, total_layers = parse_gcode_layer_extrusions(
                    gcode_bytes.decode("utf-8", errors="ignore"),
                    default_filament_index=default_fil,
                )
            except Exception as exc:
                logger.warning("解析 .3mf 内 G-code 逐层挤出量失败，将回退进度估算: %s", exc)

        return Parsed3mfResult(
            plate_index=chosen_plate_idx,
            plate_name=plate_name or fallback_plate_name or f"plate_{chosen_plate_idx}",
            usages=usages,
            thumbnail_data_url=thumb_url,
            layer_extrusions=layer_extrusions,
            total_layers=total_layers,
        )


def build_3mf_candidate_paths(gcode_file: str, subtask_name: str = "") -> list[str]:
    """
    构造拓竹打印机 FTPS 上的 .3mf 候选路径：
    拓竹 MQTT 的 gcode_file 常为 /data/Metadata/plate_1.gcode，
    真实 .3mf 文件名通常位于 /cache/<subtask_name>.3mf 或 /<subtask_name>.3mf。
    """
    candidates: list[str] = []

    def add(p: str) -> None:
        if p and p not in candidates:
            candidates.append(p)

    clean_sub = (subtask_name or "").strip()
    if clean_sub:
        base_sub = PurePosixPath(clean_sub).name
        stem = re.sub(r"(\.gcode)?\.3mf$", "", base_sub, flags=re.IGNORECASE).strip()
        if stem:
            for d in ("/cache", "", "/model"):
                prefix = f"{d}/" if d else "/"
                add(f"{prefix}{stem}.3mf")
                add(f"{prefix}{stem}.gcode.3mf")

    cleaned = (gcode_file or "").strip()
    if cleaned:
        basename = PurePosixPath(cleaned).name
        for p in (cleaned, f"/cache/{basename}", f"/{basename}", f"/model/{basename}"):
            if p.endswith(".gcode"):
                add(p[: -len(".gcode")] + ".3mf")
            add(p)

    return candidates


def download_3mf_via_ftps(
    ip: str,
    access_code: str,
    gcode_file: str,
    port: int = 990,
    timeout: float = 20.0,
    subtask_name: str = "",
) -> bytes:
    """通过打印机局域网隐式 FTPS (990) 只读下载对应 .3mf 至内存 BytesIO。"""
    candidates = build_3mf_candidate_paths(gcode_file, subtask_name=subtask_name)

    ftp = ImplicitFTPTLS()
    ftp.connect(host=ip, port=port, timeout=timeout)
    try:
        ftp.login(user="bblp", passwd=access_code)
        ftp.prot_p()
        last_err: Exception | None = None

        def try_retrieve(remote_path: str) -> bytes | None:
            nonlocal last_err
            buf = io.BytesIO()
            try:
                ftp.retrbinary(f"RETR {remote_path}", buf.write)
                raw = buf.getvalue()
                if raw and zipfile.is_zipfile(io.BytesIO(raw)):
                    return raw
            except Exception as exc:
                last_err = exc
            return None

        for remote_path in candidates:
            raw = try_retrieve(remote_path)
            if raw is not None:
                return raw

        # 兜底：列举 /cache 与 / 目录，按 subtask_name 模糊匹配 .3mf 文件
        stem = re.sub(r"(\.gcode)?\.3mf$", "", PurePosixPath((subtask_name or "").strip()).name, flags=re.IGNORECASE).lower()
        if stem:
            for directory in ("/cache", "/"):
                try:
                    entries = ftp.nlst(directory)
                except Exception:
                    continue
                for entry in entries:
                    name_lower = PurePosixPath(entry).name.lower()
                    if name_lower.endswith(".3mf") and stem in name_lower:
                        full_path = entry if entry.startswith("/") else f"{directory.rstrip('/')}/{entry}"
                        raw = try_retrieve(full_path)
                        if raw is not None:
                            return raw

        raise FileNotFoundError(f"未能通过 FTPS 读取有效 .3mf ({candidates}): {last_err}")
    finally:
        try:
            ftp.quit()
        except Exception:
            ftp.close()
````

---

## 文件 2：`src/mqtt_worker.py`

> 完整替换 `edge-agent/src/mqtt_worker.py`，SHA-256: `930eeacd80f31b459f8ca13e467083c3c4bd527ef8f6cda35798153d3557ce4d`

````python
from __future__ import annotations

import json
import logging
import re
import ssl
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

import paho.mqtt.client as mqtt

from cloud_client import CloudClient
from config import PrinterConfig
from ftps_parser import Parsed3mfResult, download_3mf_via_ftps, parse_3mf_bytes

logger = logging.getLogger("edge.mqtt")

ZERO_UUID = "00000000000000000000000000000000"
NOZZLE_UNBOUND_MIN = 0xFD00  # 65023 (0xFDFF) / 65279 (0xFEFF) / 65535 (0xFFFF) 均为喷嘴未绑定哨兵值


def extract_nozzle_info(print_data: dict[str, Any]) -> dict[int, dict[str, Any]]:
    """
    提取 P3C Swaptek 喷嘴端绑定信息（print.device.nozzle.info）：
    - snow = (ams_unit_id << 8) | tray_idx，例如 AMS-33 Slot 1 -> 8448 (0x2100)，Slot 5 -> 8452 (0x2104)
    - 已解绑空通道：snow = 65023 (0xFDFF), rfid = 0, stat = 0
    """
    raw_list: Any = None
    device_block = print_data.get("device")
    if isinstance(device_block, dict):
        nozzle_block = device_block.get("nozzle")
        if isinstance(nozzle_block, dict) and isinstance(nozzle_block.get("info"), list):
            raw_list = nozzle_block["info"]
    if raw_list is None and isinstance(print_data.get("nozzle_info"), list):
        raw_list = print_data["nozzle_info"]
    if not isinstance(raw_list, list):
        return {}

    result: dict[int, dict[str, Any]] = {}
    for idx, item in enumerate(raw_list):
        if not isinstance(item, dict):
            continue
        nozzle_id = _to_int(item.get("id"))
        if nozzle_id is None:
            nozzle_id = idx
        result[nozzle_id] = {
            "id": nozzle_id,
            "snow": _to_int(item.get("snow")),
            "rfid": _to_int(item.get("rfid")),
            "stat": _to_int(item.get("stat")),
        }
    return result


def decode_nozzle_snow(snow: int | None) -> tuple[int, int] | None:
    """将喷嘴 snow 编码解码为 (ams_unit_id, 0-based tray_idx)；未绑定哨兵值返回 None。"""
    if snow is None or snow < 0 or snow >= NOZZLE_UNBOUND_MIN:
        return None
    return (snow >> 8, snow & 0xFF)


def is_nozzle_unbound(entry: dict[str, Any] | None) -> bool:
    """判断 P3C Swaptek 喷嘴通道是否明确处于未绑定/空通道状态（snow>=0xFD00 且 stat=0 且 rfid=0）。"""
    if not entry:
        return False
    snow = entry.get("snow")
    stat = entry.get("stat")
    rfid = entry.get("rfid")
    return (
        snow is not None
        and (snow >= NOZZLE_UNBOUND_MIN or snow < 0)
        and stat in (None, 0)
        and rfid in (None, 0)
    )


def apply_nozzle_crosscheck(
    slots: list[dict[str, Any]],
    nozzle_info: dict[int, dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    """
    交叉校验 P3C AMS 3P 槽位与喷嘴端 device.nozzle.info 绑定状态：
    AMS 3P 无机械微动开关，耗材用完/取出后 ams.tray 会保留旧缓存，但喷嘴端 snow 会立即变为 65023 (rfid=0, stat=0)。
    仅对存在对应喷嘴通道且明确已解绑的 AMS 3P 槽位清除残留缓存，避免误伤外挂或无独立喷嘴通道的槽位。
    """
    if not nozzle_info:
        return [dict(s) for s in slots]

    bound_snows: set[int] = set()
    bound_unit_ids: set[int] = set()
    for entry in nozzle_info.values():
        decoded = decode_nozzle_snow(entry.get("snow"))
        if decoded is not None:
            bound_snows.add(int(entry["snow"]))
            bound_unit_ids.add(decoded[0])

    cleaned: list[dict[str, Any]] = []
    for raw_slot in slots:
        slot = dict(raw_slot)
        ams_id = str(slot.get("ams_id") or "")
        slot_id_str = str(slot.get("slot_id") or "")
        if (
            not slot.get("is_empty")
            and ams_id.startswith("AMS-")
            and ams_id[4:].isdigit()
            and slot_id_str.isdigit()
        ):
            unit_id = int(ams_id[4:])
            tray_idx = int(slot_id_str) - 1
            # 仅对 P3C 内置 AMS 3P (unit_id=33) 或已被喷嘴端 snow 绑定的 AMS 单元执行交叉校验
            if unit_id == 33 or unit_id in bound_unit_ids:
                expected_snow = (unit_id << 8) | tray_idx
                paired_nozzle = nozzle_info.get(tray_idx)
                if expected_snow not in bound_snows and is_nozzle_unbound(paired_nozzle):
                    slot["is_empty"] = True
                    slot["tray_uuid"] = None
                    slot["tag_uid"] = None
                    slot["material"] = None
                    slot["sub_brand"] = None
                    slot["tray_info_idx"] = None
                    slot["color_hex"] = None
                    slot["remain_pct"] = None
        cleaned.append(slot)
    return cleaned


def _to_int(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        return int(float(val))
    except (ValueError, TypeError):
        return None


def _to_float(val: Any) -> float | None:
    if val is None or val == "":
        return None
    try:
        return float(val)
    except (ValueError, TypeError):
        return None


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def build_dedup_key(
    printer_serial: str,
    subtask_id: str | None,
    gcode_file: str | None,
    finished_at_ts: float,
) -> str:
    sid = (subtask_id or "").strip()
    if sid and sid != "0":
        return f"{printer_serial}:{sid}"
    bucket_5min = int(finished_at_ts // 300) * 300
    gfile = (gcode_file or "unknown").strip()
    return f"{printer_serial}:{gfile}:{bucket_5min}"


def extract_ams_payload(
    printer: PrinterConfig,
    print_data: dict[str, Any],
    gcode_state: str | None = None,
    last_sync_error: str | None = None,
    nozzle_info: dict[int, dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """将拓竹 MQTT print 报文解析为符合 SPEC v1.2 的 /api/ingest/ams-snapshot 请求体。"""
    has_ams_section = any(k in print_data for k in ("ams", "vt_tray", "vir_slot"))
    if not has_ams_section:
        return None

    ams_units: list[dict[str, Any]] = []
    slots: list[dict[str, Any]] = []

    def parse_single_tray(ams_id: str, raw: dict[str, Any], fallback_idx: int) -> dict[str, Any]:
        slot_num = _to_int(raw.get("id"))
        slot_id = str(slot_num + 1) if slot_num is not None else str(fallback_idx + 1)
        tray_uuid = str(raw.get("tray_uuid") or "").strip().upper()
        material = str(raw.get("tray_type") or "").strip()
        sub_brand = str(raw.get("tray_sub_brands") or "").strip()
        color_hex = str(raw.get("tray_color") or "").strip().upper()
        has_valid_rfid = bool(tray_uuid) and tray_uuid != ZERO_UUID
        is_empty = not has_valid_rfid and not material and not color_hex

        return {
            "ams_id": ams_id,
            "slot_id": slot_id,
            "is_empty": is_empty,
            "tray_uuid": tray_uuid or None,
            "tag_uid": str(raw.get("tag_uid") or "").strip().upper() or None,
            "material": material or None,
            "sub_brand": sub_brand or None,
            "tray_info_idx": str(raw.get("tray_info_idx") or "").strip() or None,
            "color_hex": color_hex or None,
            "diameter_mm": _to_float(raw.get("tray_diameter")) or 1.75,
            "tray_weight_g": _to_float(raw.get("tray_weight")),
            "remain_pct": _to_int(raw.get("remain")),
            "nozzle_temp_min": _to_int(raw.get("nozzle_temp_min")),
            "nozzle_temp_max": _to_int(raw.get("nozzle_temp_max")),
            "bed_temp": _to_int(raw.get("bed_temp")),
            "drying_temp": _to_int(raw.get("drying_temp")),
            "drying_time_h": _to_int(raw.get("drying_time")),
        }

    ams_block = print_data.get("ams")
    if isinstance(ams_block, dict) and isinstance(ams_block.get("ams"), list):
        for idx, unit in enumerate(ams_block["ams"]):
            if not isinstance(unit, dict):
                continue
            unit_id = str(unit.get("id", idx))
            ams_id = f"AMS-{unit_id}"
            raw_trays = unit.get("tray") if isinstance(unit.get("tray"), list) else []
            ams_units.append(
                {
                    "ams_id": ams_id,
                    "slot_count": max(1, len(raw_trays)) if raw_trays else 4,
                    "temp": _to_float(unit.get("temp")),
                    "humidity": _to_int(unit.get("humidity_raw")) or _to_int(unit.get("humidity")),
                    "dry_time": _to_int(unit.get("dry_time")) or 0,
                }
            )
            for t_idx, raw_tray in enumerate(raw_trays):
                if isinstance(raw_tray, dict):
                    slots.append(parse_single_tray(ams_id, raw_tray, t_idx))

    vt_tray = print_data.get("vt_tray")
    if isinstance(vt_tray, dict):
        ams_units.append({"ams_id": "external", "slot_count": 1})
        slots.append(parse_single_tray("external", vt_tray, 0))

    vir_slot = print_data.get("vir_slot")
    if isinstance(vir_slot, list) and vir_slot:
        ams_units.append({"ams_id": "external", "slot_count": len(vir_slot)})
        for v_idx, raw_v in enumerate(vir_slot):
            if isinstance(raw_v, dict):
                slots.append(parse_single_tray("external", raw_v, v_idx))

    if not slots:
        return None

    effective_nozzle_info = nozzle_info if nozzle_info is not None else extract_nozzle_info(print_data)
    checked_slots = apply_nozzle_crosscheck(slots, effective_nozzle_info)

    return {
        "printer_serial": printer.serial,
        "printer_name": printer.name,
        "printer_model": printer.model,
        "gcode_state": gcode_state or print_data.get("gcode_state"),
        "last_sync_error": last_sync_error,
        "ams_units": ams_units,
        "slots": checked_slots,
    }


@dataclass
class RunoutHandover:
    tray_index: int
    exhausted_slot: dict[str, Any]
    at_progress_pct: int
    at_layer: int
    runout_payload: dict[str, Any]
    runout_dedup_key: str = ""
    pre_settled_g: float | None = None
    runout_sent: bool = False
    replacement_tray_index: int | None = None
    replacement_slot: dict[str, Any] | None = None


@dataclass
class ActivePrintSession:
    subtask_id: str
    plate_name: str
    gcode_file: str
    started_at_iso: str
    started_at_ts: float
    ams_mapping: list[int] = field(default_factory=list)
    initial_ams_mapping: list[int] = field(default_factory=list)
    max_progress_pct: int = 0
    current_layer: int = 0
    total_layers: int = 0
    start_slot_remains: dict[tuple[str, str], tuple[int, float, dict[str, Any]]] = field(default_factory=dict)
    known_slots_by_idx: dict[int, dict[str, Any]] = field(default_factory=dict)
    active_tray_indices: set[int] = field(default_factory=set)
    runout_handovers: list[RunoutHandover] = field(default_factory=list)
    parsed_3mf: Parsed3mfResult | None = None


FtpsLoader = Callable[..., bytes]


class PrinterMqttWorker:
    """单台拓竹打印机无状态 MQTT 监听 + 打印任务结算器。"""

    def __init__(
        self,
        printer: PrinterConfig,
        cloud: CloudClient,
        heartbeat_interval_sec: int = 30,
        pushall_interval_sec: int = 300,
        debug_dump_raw: bool = False,
        ftps_loader: FtpsLoader | None = None,
    ) -> None:
        self.printer = printer
        self.cloud = cloud
        self.heartbeat_interval_sec = heartbeat_interval_sec
        self.pushall_interval_sec = pushall_interval_sec
        self.debug_dump_raw = debug_dump_raw
        self._ftps_loader = ftps_loader or (
            lambda ip, code, gfile, port, subtask_name="": download_3mf_via_ftps(
                ip, code, gfile, port=port, subtask_name=subtask_name
            )
        )
        self._custom_ftps_loader = ftps_loader is not None

        self._client: mqtt.Client | None = None
        self._connected = False
        self._stop_event = threading.Event()
        self._heartbeat_thread: threading.Thread | None = None
        self._last_pushall_ts: float = 0.0

        self._dumped_raw = False
        self._last_snapshot_sig: str | None = None
        self._last_gcode_state: str | None = None
        self._last_sync_error: str | None = None
        self._latest_raw_slots: list[dict[str, Any]] = []
        self._latest_slots: list[dict[str, Any]] = []
        self._latest_ams_units: list[dict[str, Any]] = []
        self._latest_nozzle_info: dict[int, dict[str, Any]] = {}
        self._nozzle_last_bound: dict[int, tuple[int, int, dict[str, Any]]] = {}
        self._last_known_non_empty_slots: dict[tuple[str, str], dict[str, Any]] = {}
        self._logged_diag_keys: set[str] = set()
        self._active_session: ActivePrintSession | None = None
        self._last_tray_now: int | None = None
        self._reported_runouts: set[str] = set()

    def _normalize_tray_index(
        self,
        raw_tray: int | None,
        *lookups: dict[int, dict[str, Any]],
    ) -> int | None:
        """兼容标准化 tray_now：过滤 255/-1/未绑定哨兵值，保留 254 外挂，并将 snow 编码 (>=256) 解码回全局槽位索引。"""
        if raw_tray is None or raw_tray in (-1, 255) or raw_tray >= NOZZLE_UNBOUND_MIN or raw_tray < 0:
            return None
        if raw_tray == 254:
            return 254
        if raw_tray >= 256:
            decoded = decode_nozzle_snow(raw_tray)
            if decoded is None:
                return None
            unit_id, tray_idx = decoded
            target_ams_id = f"AMS-{unit_id}"
            target_slot_id = str(tray_idx + 1)
            for lookup in lookups:
                for g_idx, slot in lookup.items():
                    if slot.get("ams_id") == target_ams_id and str(slot.get("slot_id")) == target_slot_id:
                        return g_idx
            return tray_idx
        return raw_tray

    def _find_slot_snapshot(
        self,
        ams_id: str,
        slot_id: str,
        *lookups: dict[int, dict[str, Any]],
    ) -> tuple[int | None, dict[str, Any] | None]:
        """按 (ams_id, slot_id) 查找非空槽位快照及其全局索引，并回退查询历史非空槽位缓存。"""
        target_slot_id = str(slot_id)
        for lookup in lookups:
            for g_idx, slot in lookup.items():
                if (
                    slot.get("ams_id") == ams_id
                    and str(slot.get("slot_id")) == target_slot_id
                    and not slot.get("is_empty")
                ):
                    return g_idx, slot

        fallback_idx: int | None = None
        for lookup in lookups:
            for g_idx, slot in lookup.items():
                if slot.get("ams_id") == ams_id and str(slot.get("slot_id")) == target_slot_id:
                    fallback_idx = g_idx
                    break
            if fallback_idx is not None:
                break

        cached = self._last_known_non_empty_slots.get((ams_id, target_slot_id))
        if cached and not cached.get("is_empty"):
            return fallback_idx, cached

        return fallback_idx, None

    def _slot_index_lookup(self) -> dict[int, dict[str, Any]]:
        """
        建立全局槽位编号 -> 槽位字典的映射（兼容 AMS 3P 7槽、传统 4槽及外挂 254）。
        """
        lookup: dict[int, dict[str, Any]] = {}
        ams_order = [u["ams_id"] for u in self._latest_ams_units if u["ams_id"] != "external"]
        flat_idx = 0
        for ams_id in ams_order:
            unit_slots = [s for s in self._latest_slots if s["ams_id"] == ams_id]
            unit_slots.sort(key=lambda x: int(x["slot_id"]) if str(x["slot_id"]).isdigit() else 999)
            for s in unit_slots:
                lookup[flat_idx] = s
                flat_idx += 1

        ext_slots = [s for s in self._latest_slots if s["ams_id"] == "external"]
        if ext_slots:
            lookup[254] = ext_slots[0]
        return lookup

    def _snapshot_signature(self, payload: dict[str, Any]) -> str:
        slim = [
            (
                s["ams_id"],
                s["slot_id"],
                s["is_empty"],
                s.get("tray_uuid"),
                s.get("material"),
                s.get("sub_brand"),
                s.get("color_hex"),
                s.get("remain_pct"),
            )
            for s in payload.get("slots", [])
        ]
        return json.dumps(slim, ensure_ascii=False)

    def handle_report_payload(self, payload: dict[str, Any]) -> None:
        """核心报文处理入口（纯逻辑，便于单元测试直接喂入真实/模拟 MQTT JSON）。"""
        print_data = payload.get("print")
        if not isinstance(print_data, dict):
            return

        if self.debug_dump_raw and not self._dumped_raw and "ams" in print_data:
            self._dumped_raw = True
            logger.info("[DEBUG_DUMP_RAW %s] %s", self.printer.name, json.dumps(payload, ensure_ascii=False))

        prev_state = self._last_gcode_state
        gcode_state = print_data.get("gcode_state") or prev_state
        if gcode_state:
            self._last_gcode_state = str(gcode_state).upper()

        # 1. 合并 P3C Swaptek 喷嘴端绑定信息（device.nozzle.info），并与 AMS 槽位交叉校验过滤缓存残留
        prev_slots_lookup = self._slot_index_lookup()
        prev_tray_now = self._last_tray_now
        prev_nozzle_info = {k: dict(v) for k, v in self._latest_nozzle_info.items()}

        incoming_nozzle_info = extract_nozzle_info(print_data)
        if incoming_nozzle_info:
            # 逐字段合并增量喷嘴报文，避免下帧仅推送 rfid/stat 时被 None 覆盖丢失 snow
            for nid, inc in incoming_nozzle_info.items():
                merged = dict(
                    self._latest_nozzle_info.get(
                        nid,
                        {"id": nid, "snow": None, "rfid": None, "stat": None},
                    )
                )
                for field_key in ("snow", "rfid", "stat"):
                    if inc.get(field_key) is not None:
                        merged[field_key] = inc[field_key]
                self._latest_nozzle_info[nid] = merged

        raw_snap = extract_ams_payload(
            self.printer,
            print_data,
            gcode_state=self._last_gcode_state,
            last_sync_error=self._last_sync_error,
            nozzle_info={},
        )
        snap: dict[str, Any] | None = None
        if raw_snap is not None:
            self._latest_raw_slots = raw_snap["slots"]
            self._latest_ams_units = raw_snap["ams_units"]
            snap = dict(raw_snap)
            snap["slots"] = apply_nozzle_crosscheck(self._latest_raw_slots, self._latest_nozzle_info)
        elif incoming_nozzle_info and self._latest_raw_slots and self._latest_ams_units:
            # 增量报文仅推送了 device.nozzle.info（不含 ams 字段）时，立即用最新喷嘴状态重算槽位
            snap = {
                "printer_serial": self.printer.serial,
                "printer_name": self.printer.name,
                "printer_model": self.printer.model,
                "gcode_state": self._last_gcode_state,
                "last_sync_error": self._last_sync_error,
                "ams_units": self._latest_ams_units,
                "slots": apply_nozzle_crosscheck(self._latest_raw_slots, self._latest_nozzle_info),
            }

        if snap is not None:
            self._latest_slots = snap["slots"]
            in_active_print = (
                self._last_gcode_state in ("RUNNING", "PAUSE", "PREPARE")
                or prev_state in ("RUNNING", "PAUSE", "PREPARE")
                or self._active_session is not None
            )
            for slot_item in self._latest_slots:
                s_key = (str(slot_item.get("ams_id") or ""), str(slot_item.get("slot_id") or ""))
                if not slot_item.get("is_empty"):
                    self._last_known_non_empty_slots[s_key] = dict(slot_item)
                elif not in_active_print:
                    self._last_known_non_empty_slots.pop(s_key, None)

            sig = self._snapshot_signature(snap)
            if sig != self._last_snapshot_sig:
                ok, err = self.cloud.post_ams_snapshot(snap)
                if ok:
                    self._last_snapshot_sig = sig
                    self._last_sync_error = None
                else:
                    self._last_sync_error = err

        # 2. 打印任务状态机追踪与结束结算
        self._track_print_lifecycle(print_data, prev_state, self._last_gcode_state)

        # 2.5 维护跨帧喷嘴绑定记录，消除「snow 先变 65023、后续帧 stat/rfid 才归零」导致的 2 帧漏判
        curr_lookup_after = self._slot_index_lookup()
        known_lookup_after = self._active_session.known_slots_by_idx if self._active_session else {}
        for nid, entry in self._latest_nozzle_info.items():
            decoded = decode_nozzle_snow(entry.get("snow"))
            if decoded is not None:
                unit_id, tray_idx = decoded
                _, slot_snap = self._find_slot_snapshot(
                    f"AMS-{unit_id}",
                    str(tray_idx + 1),
                    curr_lookup_after,
                    prev_slots_lookup,
                    known_lookup_after,
                )
                if slot_snap is not None:
                    self._nozzle_last_bound[nid] = (unit_id, tray_idx, dict(slot_snap))

        newly_unbound_nozzles: list[tuple[int, int, int, dict[str, Any]]] = []
        is_print_active = (
            self._last_gcode_state in ("RUNNING", "PAUSE", "PREPARE")
            or self._active_session is not None
        )
        for nid in list(self._nozzle_last_bound.keys()):
            if is_nozzle_unbound(self._latest_nozzle_info.get(nid)):
                unit_id, tray_idx, bound_slot = self._nozzle_last_bound.pop(nid)
                if is_print_active:
                    newly_unbound_nozzles.append((nid, unit_id, tray_idx, bound_slot))
                else:
                    logger.info(
                        "[%s] 待机状态喷嘴 T%d 解绑 (%s/槽位%s)，视为人工取料不触发断料",
                        self.printer.name,
                        nid,
                        bound_slot.get("ams_id"),
                        bound_slot.get("slot_id"),
                    )

        # 3. 检测打印中耗材断料告警（HMS 断料码 / print_error / 自动续料 / P3C 喷嘴端解绑）
        self._detect_filament_runout(
            print_data,
            prev_slots_lookup,
            prev_tray_now,
            prev_nozzle_info,
            newly_unbound_nozzles=newly_unbound_nozzles,
        )

    def _detect_filament_runout(
        self,
        print_data: dict[str, Any],
        prev_slots_lookup: dict[int, dict[str, Any]],
        prev_tray_now: int | None,
        prev_nozzle_info: dict[int, dict[str, Any]] | None = None,
        newly_unbound_nozzles: list[tuple[int, int, int, dict[str, Any]]] | None = None,
    ) -> None:
        curr_lookup = self._slot_index_lookup()
        known_lookup = self._active_session.known_slots_by_idx if self._active_session else {}

        ams_block = print_data.get("ams")
        raw_curr_tray_now = _to_int(ams_block.get("tray_now")) if isinstance(ams_block, dict) else None
        curr_tray_now = self._normalize_tray_index(raw_curr_tray_now, curr_lookup, prev_slots_lookup, known_lookup)
        prev_tray_now = self._normalize_tray_index(prev_tray_now, prev_slots_lookup, curr_lookup, known_lookup)
        if curr_tray_now is not None:
            self._last_tray_now = curr_tray_now

        # 仅在打印活跃期间（RUNNING / PAUSE / PREPARE）或存在活动打印会话时检测断料，避免待机误判
        if self._last_gcode_state not in ("RUNNING", "PAUSE", "PREPARE") and self._active_session is None:
            return

        runout_reason: str | None = None
        hms_code_str: str | None = None
        target_slot: dict[str, Any] | None = None
        exhausted_idx: int | None = None
        replacement_idx: int | None = None
        replacement_slot: dict[str, Any] | None = None
        newly_unbound = newly_unbound_nozzles or []
        session_key = self._active_session.subtask_id if self._active_session else "live"

        def resolve_non_empty_slot(idx: int | None) -> dict[str, Any] | None:
            if idx is None:
                return None
            for src in (curr_lookup, prev_slots_lookup, known_lookup):
                cand = src.get(idx)
                if cand and not cand.get("is_empty"):
                    return cand
            base_slot = curr_lookup.get(idx) or prev_slots_lookup.get(idx) or known_lookup.get(idx)
            if base_slot and base_slot.get("ams_id") and base_slot.get("slot_id"):
                cached = self._last_known_non_empty_slots.get(
                    (str(base_slot["ams_id"]), str(base_slot["slot_id"]))
                )
                if cached and not cached.get("is_empty"):
                    return cached
            return base_slot if (base_slot and not base_slot.get("is_empty")) else None

        active_indices: set[int] = set()
        effective_map: list[int] = []
        if self._active_session is not None:
            effective_map = self._active_session.initial_ams_mapping or self._active_session.ams_mapping
            for m_idx in self._active_session.initial_ams_mapping:
                if m_idx >= 0:
                    active_indices.add(m_idx)
            for m_idx in self._active_session.ams_mapping:
                if m_idx >= 0:
                    active_indices.add(m_idx)
            active_indices.update(self._active_session.active_tray_indices)
        if prev_tray_now is not None:
            active_indices.add(prev_tray_now)

        just_emptied_active: list[tuple[int, dict[str, Any]]] = []
        for g_idx, prev_slot in prev_slots_lookup.items():
            if prev_slot.get("is_empty"):
                continue
            curr_slot = curr_lookup.get(g_idx)
            if curr_slot and curr_slot.get("is_empty") and g_idx in active_indices:
                just_emptied_active.append((g_idx, prev_slot))

        def resolve_fallback_exhausted() -> tuple[int | None, dict[str, Any] | None]:
            if curr_tray_now is not None and (curr_lookup.get(curr_tray_now) or {}).get("is_empty"):
                slot_cand = resolve_non_empty_slot(curr_tray_now)
                if slot_cand is not None:
                    return curr_tray_now, slot_cand
            if newly_unbound:
                _, u_id, t_idx, b_slot = newly_unbound[0]
                g_idx, s_cand = self._find_slot_snapshot(
                    f"AMS-{u_id}",
                    str(t_idx + 1),
                    prev_slots_lookup,
                    known_lookup,
                    curr_lookup,
                )
                return (g_idx if g_idx is not None else (t_idx if u_id == 33 else None)), (s_cand or b_slot)
            if just_emptied_active:
                return just_emptied_active[0]
            for idx_cand in (curr_tray_now, prev_tray_now):
                if idx_cand is not None:
                    slot_cand = resolve_non_empty_slot(idx_cand)
                    if slot_cand is not None:
                        return idx_cand, slot_cand
            if len(effective_map) == 1 and effective_map[0] >= 0:
                slot_cand = resolve_non_empty_slot(effective_map[0])
                if slot_cand is not None:
                    return effective_map[0], slot_cand
            return None, None

        # A. 检测 print_error 断料错误码（覆盖 07xx8011 / 07xx2000 / 12xx8001 / 12xx8011 / 03008001 / 03008003 / 03008007）
        print_error_int = _to_int(print_data.get("print_error"))
        if print_error_int and print_error_int > 0:
            err_hex = f"{print_error_int:08X}"
            is_err_runout = bool(
                re.fullmatch(r"07[0-9A-F]{2}8011", err_hex)
                or re.fullmatch(r"07[0-9A-F]{2}2000", err_hex)
                or re.fullmatch(r"12[0-9A-F]{2}8001", err_hex)
                or re.fullmatch(r"12[0-9A-F]{2}8011", err_hex)
                or err_hex in ("03008001", "03008003", "03008007")
            )
            if is_err_runout:
                runout_reason = "print_error_runout"
                hms_code_str = err_hex
                exhausted_idx, target_slot = resolve_fallback_exhausted()
            else:
                diag_key = f"{session_key}:err:{err_hex}"
                if diag_key not in self._logged_diag_keys:
                    self._logged_diag_keys.add(diag_key)
                    logger.info(
                        "[%s] 打印期间收到未归类 print_error=%s (state=%s, tray_now=%s, nozzle=%s)",
                        self.printer.name,
                        err_hex,
                        self._last_gcode_state,
                        raw_curr_tray_now,
                        self._latest_nozzle_info,
                    )

        # B. 检测 hms 数组中的断料告警码（如 07002000 / 07008011 / 12xx8001 / 12xx8011 / 03008001）
        if runout_reason is None and isinstance(print_data.get("hms"), list):
            for entry in print_data["hms"]:
                if not isinstance(entry, dict):
                    continue
                attr = _to_int(entry.get("attr")) or 0
                code = _to_int(entry.get("code")) or 0
                attr_hex = f"{attr:08X}"
                code_hex = f"{code:08X}"
                is_ams_runout = (
                    re.fullmatch(r"07[0-9A-F]{2}2000", attr_hex)
                    or re.fullmatch(r"07[0-9A-F]{2}8011", attr_hex)
                    or (attr_hex.startswith("07") and code_hex.endswith("8011"))
                    or re.fullmatch(r"12[0-9A-F]{2}8001", attr_hex)
                    or re.fullmatch(r"12[0-9A-F]{2}8011", attr_hex)
                    or attr_hex == "03008001"
                )
                if is_ams_runout:
                    runout_reason = "hms_runout"
                    hms_code_str = f"{attr_hex}-{code_hex}"
                    exhausted_idx, target_slot = resolve_fallback_exhausted()
                    break
                if attr or code:
                    hms_pair = f"{attr_hex}-{code_hex}"
                    diag_key = f"{session_key}:hms:{hms_pair}"
                    if diag_key not in self._logged_diag_keys:
                        self._logged_diag_keys.add(diag_key)
                        logger.info(
                            "[%s] 打印期间收到未归类 HMS 告警=%s (state=%s, tray_now=%s)",
                            self.printer.name,
                            hms_pair,
                            self._last_gcode_state,
                            raw_curr_tray_now,
                        )

        # C. 检测 AMS 自动续料耗尽：打印期间原活跃槽位变为空槽，且切到了同材质同色另一槽位
        #    兼容单帧切换与多帧先空槽后切槽两种固件上报时序
        if (
            runout_reason is None
            and prev_tray_now is not None
            and curr_tray_now is not None
            and curr_tray_now != prev_tray_now
        ):
            prev_slot_before = resolve_non_empty_slot(prev_tray_now)
            prev_slot_now = curr_lookup.get(prev_tray_now)
            next_slot_now = curr_lookup.get(curr_tray_now)
            if (
                prev_slot_before
                and not prev_slot_before.get("is_empty")
                and prev_slot_now
                and prev_slot_now.get("is_empty")
                and next_slot_now
                and not next_slot_now.get("is_empty")
                and (prev_slot_before.get("material") or "").lower()
                == (next_slot_now.get("material") or "").lower()
                and (prev_slot_before.get("color_hex") or "").upper()
                == (next_slot_now.get("color_hex") or "").upper()
            ):
                runout_reason = "auto_refill_exhausted"
                exhausted_idx = prev_tray_now
                target_slot = prev_slot_before
                replacement_idx = curr_tray_now
                replacement_slot = next_slot_now

        # D. 检测 P3C Swaptek 喷嘴端通道解绑断料：
        #    优先消费跨帧持久化的喷嘴解绑事件（防 2 帧分包漏判），并兼容单帧 prev_nozzle_info 突变
        if runout_reason is None and newly_unbound:
            _, unit_id, tray_idx, bound_slot = newly_unbound[0]
            matched_idx, matched_slot = self._find_slot_snapshot(
                f"AMS-{unit_id}",
                str(tray_idx + 1),
                prev_slots_lookup,
                known_lookup,
                curr_lookup,
            )
            if matched_idx is None and unit_id == 33:
                matched_idx = tray_idx
            runout_reason = "nozzle_unbound_runout"
            exhausted_idx = matched_idx
            target_slot = bound_slot or matched_slot
            if curr_tray_now is not None and curr_tray_now != matched_idx:
                cand_repl = curr_lookup.get(curr_tray_now)
                if cand_repl and not cand_repl.get("is_empty"):
                    replacement_idx = curr_tray_now
                    replacement_slot = cand_repl

        if runout_reason is None and prev_nozzle_info:
            for nozzle_id, prev_entry in prev_nozzle_info.items():
                decoded = decode_nozzle_snow(prev_entry.get("snow"))
                curr_entry = self._latest_nozzle_info.get(nozzle_id)
                if decoded is None or not is_nozzle_unbound(curr_entry):
                    continue
                unit_id, tray_idx = decoded
                matched_global_idx, matched_slot = self._find_slot_snapshot(
                    f"AMS-{unit_id}",
                    str(tray_idx + 1),
                    prev_slots_lookup,
                    known_lookup,
                    curr_lookup,
                )
                if matched_slot is not None:
                    if matched_global_idx is None and unit_id == 33:
                        matched_global_idx = tray_idx
                    runout_reason = "nozzle_unbound_runout"
                    exhausted_idx = matched_global_idx
                    target_slot = matched_slot
                    if curr_tray_now is not None and curr_tray_now != matched_global_idx:
                        cand_repl = curr_lookup.get(curr_tray_now)
                        if cand_repl and not cand_repl.get("is_empty"):
                            replacement_idx = curr_tray_now
                            replacement_slot = cand_repl
                    break

        # E1. 跨色/跨材质人工接替续打（原活跃槽位变空并切换到另一非空槽位，不限制同色）
        if (
            runout_reason is None
            and prev_tray_now is not None
            and curr_tray_now is not None
            and curr_tray_now != prev_tray_now
        ):
            prev_slot_before = resolve_non_empty_slot(prev_tray_now)
            prev_slot_now = curr_lookup.get(prev_tray_now)
            next_slot_now = curr_lookup.get(curr_tray_now)
            if (
                prev_slot_before
                and not prev_slot_before.get("is_empty")
                and prev_slot_now
                and prev_slot_now.get("is_empty")
                and next_slot_now
                and not next_slot_now.get("is_empty")
            ):
                runout_reason = "cross_color_handover_exhausted"
                exhausted_idx = prev_tray_now
                target_slot = prev_slot_before
                replacement_idx = curr_tray_now
                replacement_slot = next_slot_now

        # E2. 暂停/准备期间活跃槽位变空兜底（防无 HMS/喷嘴报文时人工取走用尽料盘漏报）
        if runout_reason is None and self._last_gcode_state in ("PAUSE", "PREPARE") and just_emptied_active:
            g_idx, emptied_slot = just_emptied_active[0]
            runout_reason = "paused_slot_emptied_runout"
            exhausted_idx = g_idx
            target_slot = emptied_slot

        if runout_reason is None or target_slot is None:
            return

        # 若断料同一帧 ams_mapping 已重映射到接替槽位而 tray_now 尚未切换，主动补全 replacement_slot
        if (
            replacement_slot is None
            and self._active_session is not None
            and exhausted_idx is not None
            and self._active_session.initial_ams_mapping
            and self._active_session.ams_mapping
        ):
            init_map = self._active_session.initial_ams_mapping
            curr_map = self._active_session.ams_mapping
            for pos in range(min(len(init_map), len(curr_map))):
                if init_map[pos] == exhausted_idx and curr_map[pos] != exhausted_idx and curr_map[pos] >= 0:
                    cand_repl = curr_lookup.get(curr_map[pos])
                    if cand_repl and not cand_repl.get("is_empty"):
                        replacement_idx = curr_map[pos]
                        replacement_slot = cand_repl
                        break

        ident = target_slot.get("tray_uuid") or f"{target_slot.get('ams_id')}:{target_slot.get('slot_id')}"
        dedup_runout = f"{session_key}::{ident}"
        if dedup_runout in self._reported_runouts:
            return

        self._reported_runouts.add(dedup_runout)
        runout_payload = {
            "printer_serial": self.printer.serial,
            "tray_uuid": target_slot.get("tray_uuid"),
            "ams_id": target_slot.get("ams_id"),
            "slot_id": target_slot.get("slot_id"),
            "hms_code": hms_code_str,
            "reason": runout_reason,
        }

        if self._active_session is not None and exhausted_idx is not None:
            sess = self._active_session
            mc_pct = _to_int(print_data.get("mc_percent"))
            at_pct = max(0, min(100, mc_pct if mc_pct is not None else sess.max_progress_pct))
            layer_num = _to_int(print_data.get("layer_num"))
            at_layer = max(0, layer_num if layer_num is not None else sess.current_layer)
            runout_dedup_key = f"{self.printer.serial}:{sess.subtask_id or sess.started_at_iso}:runout:{ident}"

            # 换盘/断料当下立刻解析 .3mf 内 G-code 逐层挤出量，精确算出本半盘已消耗克数并即时上报归零纠偏
            consumed_g = self._compute_runout_consumed_grams(sess, exhausted_idx, at_layer, at_pct)
            enriched_payload = dict(runout_payload)
            enriched_payload["runout_dedup_key"] = runout_dedup_key
            if consumed_g is not None and consumed_g > 0:
                enriched_payload["consumed_g_before_runout"] = consumed_g

            handover = RunoutHandover(
                tray_index=exhausted_idx,
                exhausted_slot=dict(target_slot),
                at_progress_pct=at_pct,
                at_layer=at_layer,
                runout_payload=enriched_payload,
                runout_dedup_key=runout_dedup_key,
                pre_settled_g=consumed_g if (consumed_g is not None and consumed_g > 0) else None,
                runout_sent=True,
                replacement_tray_index=replacement_idx,
                replacement_slot=dict(replacement_slot) if replacement_slot else None,
            )
            sess.runout_handovers.append(handover)
            logger.info(
                "[%s] 打印中断料即时结算 (%s, layer=%d, progress=%d%%, pre_settled=%.2fg): %s / 槽位%s (UUID=%s)",
                self.printer.name,
                runout_reason,
                at_layer,
                at_pct,
                consumed_g or 0.0,
                target_slot.get("ams_id"),
                target_slot.get("slot_id"),
                target_slot.get("tray_uuid"),
            )
            self.cloud.post_filament_runout(enriched_payload, enqueue_on_failure=True)
            return

        logger.info(
            "[%s] 检测到耗材用完 (%s, code=%s): %s / 槽位%s (UUID=%s)，上报云端置零并回溯纠偏",
            self.printer.name,
            runout_reason,
            hms_code_str,
            target_slot.get("ams_id"),
            target_slot.get("slot_id"),
            target_slot.get("tray_uuid"),
        )
        self.cloud.post_filament_runout(runout_payload, enqueue_on_failure=True)

    def _ensure_session_3mf(self, sess: ActivePrintSession) -> Parsed3mfResult | None:
        """按需下载并缓存当前打印会话的 .3mf 解析结果（含 G-code 逐层挤出积分），避免重复拉取 FTPS。"""
        if sess.parsed_3mf is not None:
            return sess.parsed_3mf
        if not self.printer.ftps_enabled or not (sess.gcode_file or sess.plate_name):
            return None
        try:
            if self._custom_ftps_loader:
                raw_3mf = self._ftps_loader(
                    self.printer.ip,
                    self.printer.access_code,
                    sess.gcode_file,
                    self.printer.ftps_port,
                )
            else:
                raw_3mf = self._ftps_loader(
                    self.printer.ip,
                    self.printer.access_code,
                    sess.gcode_file,
                    self.printer.ftps_port,
                    subtask_name=sess.plate_name,
                )
            sess.parsed_3mf = parse_3mf_bytes(
                raw_3mf,
                gcode_file=sess.gcode_file,
                fallback_plate_name=sess.plate_name,
            )
            self._last_sync_error = None
            return sess.parsed_3mf
        except Exception as exc:
            self._last_sync_error = f"FTPS 读取 .3mf 失败，已降级为 AMS 估算: {exc}"
            logger.warning("[%s] %s", self.printer.name, self._last_sync_error)
            return None

    def _resolve_filament_index_for_tray(
        self,
        sess: ActivePrintSession,
        parsed: Parsed3mfResult,
        tray_index: int,
    ) -> int | None:
        """定位指定全局槽位索引对应的 .3mf 1-based filament_index（支持串联续料反查原槽位）。"""
        # 若该槽位是之前某次断料的接替槽位，向上追溯找到最初映射到 ams_mapping 的源槽位
        origin_idx = tray_index
        visited: set[int] = {origin_idx}
        changed = True
        while changed:
            changed = False
            for h in sess.runout_handovers:
                if h.replacement_tray_index == origin_idx and h.tray_index not in visited:
                    origin_idx = h.tray_index
                    visited.add(origin_idx)
                    changed = True
                    break

        effective_mapping = sess.initial_ams_mapping or sess.ams_mapping
        for mapping_src in (effective_mapping, sess.ams_mapping):
            for map_pos, mapped_idx in enumerate(mapping_src):
                if mapped_idx == origin_idx:
                    fil_idx = map_pos + 1
                    if parsed.get_usage(fil_idx) is not None:
                        return fil_idx
        if len(parsed.usages) == 1 and (
            not effective_mapping
            or origin_idx in effective_mapping
            or origin_idx in sess.active_tray_indices
        ):
            return parsed.usages[0].filament_index
        return None

    def _compute_runout_consumed_grams(
        self,
        sess: ActivePrintSession,
        exhausted_idx: int,
        at_layer: int,
        at_pct: int,
    ) -> float | None:
        """在换盘当下计算刚耗尽线轴在本盘中截至当前层的精确消耗克数。"""
        parsed = self._ensure_session_3mf(sess)
        if parsed is None or not parsed.usages:
            return None
        fil_idx = self._resolve_filament_index_for_tray(sess, parsed, exhausted_idx)
        if fil_idx is None:
            return None

        # 若本耗材此前已经换过一次盘，本次从上一次换盘层/进度起算，不重复计入前卷
        prev_layer = 0
        prev_pct = 0
        for h in sess.runout_handovers:
            if h.replacement_tray_index == exhausted_idx:
                prev_layer = max(prev_layer, h.at_layer)
                prev_pct = max(prev_pct, h.at_progress_pct)

        return parsed.grams_for_layer_range(
            filament_index=fil_idx,
            start_layer_exclusive=prev_layer,
            end_layer_inclusive=at_layer if at_layer > 0 else None,
            fallback_start_pct=prev_pct,
            fallback_end_pct=at_pct,
        )

    def _capture_remain_snapshot(self) -> dict[tuple[str, str], tuple[int, float, dict[str, Any]]]:
        out: dict[tuple[str, str], tuple[int, float, dict[str, Any]]] = {}
        for s in self._latest_slots:
            rem = s.get("remain_pct")
            if isinstance(rem, int) and rem >= 0:
                weight = float(s.get("tray_weight_g") or 1000.0)
                out[(s["ams_id"], s["slot_id"])] = (rem, weight, dict(s))
        return out

    def _track_print_lifecycle(
        self,
        print_data: dict[str, Any],
        prev_state: str | None,
        curr_state: str | None,
    ) -> None:
        subtask_id = str(print_data.get("subtask_id") or "").strip()
        subtask_name = str(print_data.get("subtask_name") or "").strip()
        gcode_file = str(print_data.get("gcode_file") or "").strip()
        mc_percent = _to_int(print_data.get("mc_percent"))
        layer_num = _to_int(print_data.get("layer_num"))
        total_layer_num = _to_int(print_data.get("total_layer_num"))
        raw_mapping = print_data.get("ams_mapping")
        mapping = [int(x) for x in raw_mapping if _to_int(x) is not None] if isinstance(raw_mapping, list) else []

        # 记录当前活跃槽位（兼容自动续料 Auto-Refill 及 P3C snow 编码）
        ams_block = print_data.get("ams")
        raw_tray_now = _to_int(ams_block.get("tray_now")) if isinstance(ams_block, dict) else None
        curr_lookup_for_tray = self._slot_index_lookup()
        tray_now = self._normalize_tray_index(
            raw_tray_now,
            curr_lookup_for_tray,
            self._active_session.known_slots_by_idx if self._active_session else {},
        )

        if curr_state == "RUNNING":
            curr_lookup = curr_lookup_for_tray
            non_empty_lookup = {idx: dict(s) for idx, s in curr_lookup.items() if not s.get("is_empty")}
            need_new_session = (
                self._active_session is None
                or (subtask_id and subtask_id != "0" and self._active_session.subtask_id not in ("", subtask_id))
            )
            if need_new_session:
                self._active_session = ActivePrintSession(
                    subtask_id=subtask_id,
                    plate_name=subtask_name or gcode_file or "未命名打印",
                    gcode_file=gcode_file,
                    started_at_iso=_utc_now_iso(),
                    started_at_ts=time.time(),
                    ams_mapping=list(mapping),
                    initial_ams_mapping=list(mapping),
                    max_progress_pct=mc_percent or 0,
                    current_layer=layer_num or 0,
                    total_layers=total_layer_num or 0,
                    start_slot_remains=self._capture_remain_snapshot(),
                    known_slots_by_idx=non_empty_lookup,
                )
            else:
                sess = self._active_session
                if subtask_id and not sess.subtask_id:
                    sess.subtask_id = subtask_id
                if subtask_name and (not sess.plate_name or sess.plate_name == "未命名打印"):
                    sess.plate_name = subtask_name
                if gcode_file and not sess.gcode_file:
                    sess.gcode_file = gcode_file
                if mapping:
                    if not sess.initial_ams_mapping:
                        sess.initial_ams_mapping = list(mapping)
                    prev_map = sess.ams_mapping or sess.initial_ams_mapping
                    # 若固件在断料续打后改写了 ams_mapping（如 [2] -> [3]），保留初盘映射并即时绑定接替槽位
                    for pos in range(min(len(prev_map), len(mapping))):
                        old_idx = prev_map[pos]
                        new_idx = mapping[pos]
                        if old_idx != new_idx and new_idx >= 0:
                            cand_repl = curr_lookup.get(new_idx)
                            if cand_repl and not cand_repl.get("is_empty"):
                                for h in sess.runout_handovers:
                                    if h.replacement_slot is None and h.tray_index == old_idx:
                                        h.replacement_tray_index = new_idx
                                        h.replacement_slot = dict(cand_repl)
                                        break
                    sess.ams_mapping = list(mapping)
                if mc_percent is not None:
                    sess.max_progress_pct = max(sess.max_progress_pct, mc_percent)
                if layer_num is not None and layer_num > 0:
                    sess.current_layer = max(sess.current_layer, layer_num)
                if total_layer_num is not None and total_layer_num > 0:
                    sess.total_layers = max(sess.total_layers, total_layer_num)
                for idx, slot_info in non_empty_lookup.items():
                    if idx not in sess.known_slots_by_idx:
                        sess.known_slots_by_idx[idx] = slot_info

            if self._active_session and tray_now is not None:
                self._active_session.active_tray_indices.add(tray_now)
                # 若此前因断料暂停，恢复打印后识别接替打印的新线轴/续料槽位（兼容同色续料与跨色人工指定槽位）
                active_slot = curr_lookup.get(tray_now)
                if active_slot and not active_slot.get("is_empty"):
                    sess_ref = self._active_session
                    for h in sess_ref.runout_handovers:
                        if h.replacement_slot is not None:
                            continue
                        same_slot_new_spool = (
                            tray_now == h.tray_index
                            and active_slot.get("tray_uuid") != h.exhausted_slot.get("tray_uuid")
                        )
                        other_slot_same_filament = (
                            tray_now != h.tray_index
                            and (active_slot.get("material") or "").lower()
                            == (h.exhausted_slot.get("material") or "").lower()
                            and (active_slot.get("color_hex") or "").upper()
                            == (h.exhausted_slot.get("color_hex") or "").upper()
                        )
                        other_slot_manual_resume = (
                            tray_now != h.tray_index
                            and ((curr_lookup.get(h.tray_index) or {}).get("is_empty") is True or h.tray_index not in curr_lookup)
                            and (
                                tray_now in sess_ref.ams_mapping
                                or len(sess_ref.initial_ams_mapping or sess_ref.ams_mapping) <= 1
                            )
                        )
                        if same_slot_new_spool or other_slot_same_filament or other_slot_manual_resume:
                            h.replacement_tray_index = tray_now
                            h.replacement_slot = dict(active_slot)
                            break
            return

        # 打印进入终态：FINISH / FAILED
        if curr_state in ("FINISH", "FAILED") and prev_state in ("RUNNING", "PAUSE", "PREPARE"):
            curr_lookup = self._slot_index_lookup()
            non_empty_lookup = {idx: dict(s) for idx, s in curr_lookup.items() if not s.get("is_empty")}
            sess = self._active_session or ActivePrintSession(
                subtask_id=subtask_id,
                plate_name=subtask_name or gcode_file or "未命名打印",
                gcode_file=gcode_file,
                started_at_iso=_utc_now_iso(),
                started_at_ts=time.time(),
                ams_mapping=mapping,
                max_progress_pct=mc_percent or (100 if curr_state == "FINISH" else 0),
                start_slot_remains=self._capture_remain_snapshot(),
                known_slots_by_idx=non_empty_lookup,
            )
            if mc_percent is not None:
                sess.max_progress_pct = max(sess.max_progress_pct, mc_percent)
            if layer_num is not None and layer_num > 0:
                sess.current_layer = max(sess.current_layer, layer_num)
            if total_layer_num is not None and total_layer_num > 0:
                sess.total_layers = max(sess.total_layers, total_layer_num)
            if mapping:
                sess.ams_mapping = mapping
            if gcode_file and not sess.gcode_file:
                sess.gcode_file = gcode_file
            if subtask_name and (not sess.plate_name or sess.plate_name == "未命名打印"):
                sess.plate_name = subtask_name

            self._finalize_print_session(sess, curr_state)
            self._active_session = None
        elif curr_state == "IDLE" and prev_state in ("RUNNING", "PAUSE") and self._active_session is not None:
            # 异常中止直接回到 IDLE 时，兜底结算或冲刷暂存的断料事件，避免丢单
            sess = self._active_session
            if sess.max_progress_pct > 0 or sess.runout_handovers:
                self._finalize_print_session(sess, "FAILED")
            self._active_session = None

    def _finalize_print_session(self, sess: ActivePrintSession, final_gcode_state: str) -> None:
        now_ts = time.time()
        finished_iso = _utc_now_iso()
        duration_sec = max(0, int(now_ts - sess.started_at_ts))
        job_status = "finished" if final_gcode_state == "FINISH" else "failed"
        progress_pct = 100 if job_status == "finished" else min(99, max(0, sess.max_progress_pct))
        dedup_key = build_dedup_key(self.printer.serial, sess.subtask_id, sess.gcode_file, now_ts)

        slot_lookup = self._slot_index_lookup()
        usages: list[dict[str, Any]] = []
        usage_source = "3mf"
        thumbnail: str | None = None
        plate_name = sess.plate_name

        # 1. 优先使用缓存或通过 FTPS 读取 .3mf 精确克数、G-code 逐层挤出与缩略图
        parsed = self._ensure_session_3mf(sess)
        if parsed is not None:
            thumbnail = parsed.thumbnail_data_url
            if parsed.plate_name:
                plate_name = parsed.plate_name
            final_layer = sess.current_layer if job_status != "finished" and sess.current_layer > 0 else None

            effective_mapping = sess.initial_ams_mapping or sess.ams_mapping
            for item in parsed.usages:
                global_tray_idx: int | None = None
                map_pos = item.filament_index - 1
                if 0 <= map_pos < len(effective_mapping) and effective_mapping[map_pos] >= 0:
                    global_tray_idx = effective_mapping[map_pos]
                elif 0 <= map_pos < len(sess.ams_mapping) and sess.ams_mapping[map_pos] >= 0:
                    global_tray_idx = sess.ams_mapping[map_pos]
                elif len(parsed.usages) == 1 and len(sess.active_tray_indices) == 1:
                    global_tray_idx = next(iter(sess.active_tray_indices))
                elif len(parsed.usages) == 1 and len(sess.runout_handovers) >= 1:
                    global_tray_idx = sess.runout_handovers[0].tray_index

                # 追踪该耗材在打印过程中是否发生了断料交接（支持单次/多次及跨色接替串联）
                handover_chain: list[RunoutHandover] = []
                if global_tray_idx is not None and sess.runout_handovers:
                    root_idx = global_tray_idx
                    back_visited: set[int] = {root_idx}
                    back_changed = True
                    while back_changed:
                        back_changed = False
                        for h in sess.runout_handovers:
                            if h.replacement_tray_index == root_idx and h.tray_index not in back_visited:
                                root_idx = h.tray_index
                                back_visited.add(root_idx)
                                back_changed = True
                                break

                    cur_idx: int | None = root_idx
                    seen_ids: set[int] = set()
                    fwd_changed = True
                    while fwd_changed and cur_idx is not None:
                        fwd_changed = False
                        for h in sess.runout_handovers:
                            if h.tray_index == cur_idx and id(h) not in seen_ids:
                                handover_chain.append(h)
                                seen_ids.add(id(h))
                                cur_idx = h.replacement_tray_index
                                fwd_changed = True
                                break

                def build_usage_entry(
                    slot_info: dict[str, Any] | None,
                    planned_g: float,
                    used_g_override: float | None = None,
                    already_deducted: bool = False,
                    runout_dedup_key: str | None = None,
                ) -> dict[str, Any]:
                    entry: dict[str, Any] = {
                        "ams_id": slot_info["ams_id"] if slot_info else "",
                        "slot_id": slot_info["slot_id"] if slot_info else "",
                        "tray_uuid": slot_info.get("tray_uuid") if slot_info else None,
                        "material": (
                            (slot_info.get("sub_brand") or slot_info.get("material"))
                            if slot_info
                            else None
                        )
                        or item.material,
                        "color_hex": (slot_info.get("color_hex") if slot_info else None)
                        or item.color_hex,
                        "planned_g": round(planned_g, 2),
                    }
                    if used_g_override is not None:
                        entry["used_g"] = round(used_g_override, 2)
                    if already_deducted:
                        entry["already_deducted"] = True
                    if runout_dedup_key:
                        entry["runout_dedup_key"] = runout_dedup_key
                    return entry

                if handover_chain:
                    total_item_used_g = (
                        item.used_g
                        if job_status == "finished"
                        else parsed.grams_for_layer_range(
                            filament_index=item.filament_index,
                            start_layer_exclusive=0,
                            end_layer_inclusive=final_layer,
                            fallback_start_pct=0,
                            fallback_end_pct=progress_pct,
                        )
                    )
                    last_has_replacement = handover_chain[-1].replacement_slot is not None
                    prev_layer = 0
                    prev_pct = 0
                    allocated_g = 0.0

                    for idx_h, h in enumerate(handover_chain):
                        is_last = idx_h == len(handover_chain) - 1
                        if h.pre_settled_g is not None and h.pre_settled_g > 0:
                            seg_g = h.pre_settled_g
                            pre_deducted = True
                        elif is_last and not last_has_replacement:
                            seg_g = round(max(0.0, total_item_used_g - allocated_g), 2)
                            pre_deducted = False
                        else:
                            seg_g = parsed.grams_for_layer_range(
                                filament_index=item.filament_index,
                                start_layer_exclusive=prev_layer,
                                end_layer_inclusive=h.at_layer if h.at_layer > 0 else None,
                                fallback_start_pct=prev_pct,
                                fallback_end_pct=min(progress_pct, h.at_progress_pct),
                            )
                            pre_deducted = False

                        prev_layer = max(prev_layer, h.at_layer)
                        prev_pct = max(prev_pct, min(progress_pct, h.at_progress_pct))
                        allocated_g = round(allocated_g + seg_g, 2)
                        if seg_g > 0 or (is_last and not last_has_replacement):
                            usages.append(
                                build_usage_entry(
                                    h.exhausted_slot,
                                    seg_g,
                                    seg_g,
                                    already_deducted=pre_deducted,
                                    runout_dedup_key=h.runout_dedup_key if pre_deducted else None,
                                )
                            )

                    if last_has_replacement:
                        rem_g = round(max(0.0, total_item_used_g - allocated_g), 2)
                        if rem_g > 0:
                            usages.append(
                                build_usage_entry(
                                    handover_chain[-1].replacement_slot,
                                    rem_g,
                                    rem_g,
                                    already_deducted=False,
                                )
                            )
                else:
                    mapped_slot = slot_lookup.get(global_tray_idx) if global_tray_idx is not None else None
                    # 打印结束时若原槽位已空，回退使用开打前缓存的槽位快照，避免丢失 tray_uuid
                    if (mapped_slot is None or mapped_slot.get("is_empty")) and global_tray_idx is not None:
                        mapped_slot = sess.known_slots_by_idx.get(global_tray_idx) or mapped_slot
                    if job_status == "finished":
                        usages.append(build_usage_entry(mapped_slot, item.used_g))
                    else:
                        # 失败/取消任务：若有 G-code 逐层数据，精确按失败层号计算各色实际消耗
                        exact_failed_g = parsed.grams_for_layer_range(
                            filament_index=item.filament_index,
                            start_layer_exclusive=0,
                            end_layer_inclusive=final_layer,
                            fallback_start_pct=0,
                            fallback_end_pct=progress_pct,
                        )
                        if exact_failed_g > 0 or not parsed.has_gcode_layers:
                            usages.append(
                                build_usage_entry(
                                    mapped_slot,
                                    item.used_g,
                                    used_g_override=exact_failed_g if parsed.has_gcode_layers else None,
                                )
                            )
        else:
            usage_source = "ams_estimate"

        # 2. 降级模式：按打印前后 AMS remain% 差值估算
        if not usages and usage_source == "ams_estimate":
            end_remains = self._capture_remain_snapshot()
            for slot_key, (start_pct, weight_g, slot_info) in sess.start_slot_remains.items():
                end_tuple = end_remains.get(slot_key)
                if not end_tuple:
                    continue
                end_pct = end_tuple[0]
                diff_pct = start_pct - end_pct
                if diff_pct > 0:
                    est_g = round(weight_g * diff_pct / 100.0, 2)
                    usages.append(
                        {
                            "ams_id": slot_info["ams_id"],
                            "slot_id": slot_info["slot_id"],
                            "tray_uuid": slot_info.get("tray_uuid"),
                            "material": slot_info.get("sub_brand") or slot_info.get("material") or "Unknown",
                            "color_hex": slot_info.get("color_hex") or "CCCCCCFF",
                            "planned_g": est_g,
                            "used_g": est_g,
                        }
                    )

        job_payload = {
            "printer_serial": self.printer.serial,
            "printer_name": self.printer.name,
            "printer_model": self.printer.model,
            "dedup_key": dedup_key,
            "plate_name": plate_name,
            "gcode_file": sess.gcode_file,
            "status": job_status,
            "progress_pct": progress_pct,
            "duration_sec": duration_sec,
            "usage_source": usage_source,
            "thumbnail": thumbnail,
            "started_at": sess.started_at_iso,
            "finished_at": finished_iso,
            "usages": usages,
        }
        self.cloud.post_print_job(job_payload, enqueue_on_failure=True)

        # 兜底：若存在尚未提交的断料事件（如断料瞬间异常未发送），在打印结算后补发
        for h in sess.runout_handovers:
            if h.runout_sent:
                continue
            h.runout_sent = True
            self.cloud.post_filament_runout(h.runout_payload, enqueue_on_failure=True)

    def request_pushall(self, now: float | None = None) -> bool:
        """主动向打印机请求一次全量状态（收到回包仍走签名去重，无变化不写云端）。"""
        if not self._connected or self._client is None:
            return False
        topic_request = f"device/{self.printer.serial}/request"
        self._client.publish(topic_request, json.dumps({"pushing": {"sequence_id": "0", "command": "pushall"}}))
        self._last_pushall_ts = now if now is not None else time.monotonic()
        logger.debug("[%s] 已发送兜底 pushall 同步请求", self.printer.name)
        return True

    def maybe_request_periodic_pushall(self, now: float | None = None) -> bool:
        if not self._connected or self.pushall_interval_sec <= 0:
            return False
        current = now if now is not None else time.monotonic()
        if (current - self._last_pushall_ts) >= self.pushall_interval_sec:
            return self.request_pushall(now=current)
        return False

    def _heartbeat_loop(self) -> None:
        while not self._stop_event.wait(self.heartbeat_interval_sec):
            if self._connected:
                self.cloud.post_heartbeat(
                    {
                        "printer_serial": self.printer.serial,
                        "printer_name": self.printer.name,
                        "printer_model": self.printer.model,
                        "gcode_state": self._last_gcode_state,
                        "last_sync_error": self._last_sync_error,
                    }
                )
                self.maybe_request_periodic_pushall()
            self.cloud.flush_retries()

    def start(self) -> None:
        topic_report = f"device/{self.printer.serial}/report"

        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
        client.username_pw_set("bblp", self.printer.access_code)
        client.tls_set(cert_reqs=ssl.CERT_NONE, tls_version=ssl.PROTOCOL_TLS_CLIENT)
        client.tls_insecure_set(True)
        client.reconnect_delay_set(min_delay=2, max_delay=30)

        def on_connect(c: mqtt.Client, userdata: Any, flags: Any, rc: Any, props: Any = None) -> None:
            if rc == 0 or str(rc) == "Success":
                self._connected = True
                logger.info("[%s] MQTT 已连接 (%s:%d)", self.printer.name, self.printer.ip, self.printer.mqtt_port)
                c.subscribe(topic_report)
                self.request_pushall()
            else:
                self._connected = False
                self._last_sync_error = f"MQTT 鉴权/连接失败: rc={rc}"
                logger.error("[%s] %s", self.printer.name, self._last_sync_error)

        def on_disconnect(c: mqtt.Client, userdata: Any, flags: Any, rc: Any, props: Any = None) -> None:
            self._connected = False
            logger.warning("[%s] MQTT 连接断开 (rc=%s)，保留云端在机位置不清空", self.printer.name, rc)

        def on_message(c: mqtt.Client, userdata: Any, msg: mqtt.MQTTMessage) -> None:
            try:
                data = json.loads(msg.payload.decode("utf-8"))
                self.handle_report_payload(data)
            except Exception as exc:
                logger.warning("[%s] 处理 MQTT 报文异常: %s", self.printer.name, exc)

        client.on_connect = on_connect
        client.on_disconnect = on_disconnect
        client.on_message = on_message
        self._client = client

        client.connect_async(self.printer.ip, self.printer.mqtt_port, keepalive=60)
        client.loop_start()

        self._heartbeat_thread = threading.Thread(
            target=self._heartbeat_loop,
            name=f"hb-{self.printer.serial}",
            daemon=True,
        )
        self._heartbeat_thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._client is not None:
            self._client.loop_stop()
            self._client.disconnect()
        if self._heartbeat_thread is not None:
            self._heartbeat_thread.join(timeout=3)
````
