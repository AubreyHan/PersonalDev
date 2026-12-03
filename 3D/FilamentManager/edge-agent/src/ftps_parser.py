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
from dataclasses import dataclass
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

        return Parsed3mfResult(
            plate_index=chosen_plate_idx,
            plate_name=plate_name or fallback_plate_name or f"plate_{chosen_plate_idx}",
            usages=usages,
            thumbnail_data_url=thumb_url,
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
