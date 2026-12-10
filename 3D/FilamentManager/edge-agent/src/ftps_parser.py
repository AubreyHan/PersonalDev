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
from collections.abc import Iterable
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
    gcode_text: str | Iterable[str],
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

    line_iter: Iterable[str] = io.StringIO(gcode_text) if isinstance(gcode_text, str) else gcode_text
    for raw_line in line_iter:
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

        # 解析对应 plate 的 G-code 逐层挤出长度（使用流式解压读取，避免整段解压放大内存突破 128m 上限）
        gcode_candidates = [
            f"Metadata/plate_{chosen_plate_idx}.gcode",
            f"Metadata/plate_{target_plate_idx}.gcode",
            "Metadata/plate_1.gcode",
        ]
        gcode_name: str | None = None
        for cand in gcode_candidates:
            if cand in names:
                gcode_name = cand
                break
        if gcode_name is None:
            for n in sorted(names):
                if re.match(r"Metadata/plate_\d+\.gcode$", n, re.IGNORECASE):
                    gcode_name = n
                    break

        layer_extrusions: dict[int, dict[int, float]] = {}
        total_layers = 0
        if gcode_name:
            default_fil = usages[0].filament_index if usages else 1
            try:
                with zf.open(gcode_name, "r") as raw_gcode_stream:
                    text_stream = io.TextIOWrapper(raw_gcode_stream, encoding="utf-8", errors="ignore")
                    layer_extrusions, total_layers = parse_gcode_layer_extrusions(
                        text_stream,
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
                if buf.tell() > 0:
                    buf.seek(0)
                    if zipfile.is_zipfile(buf):
                        raw = buf.getvalue()
                        buf.close()
                        return raw
            except Exception as exc:
                last_err = exc
            finally:
                if not buf.closed:
                    buf.close()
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
