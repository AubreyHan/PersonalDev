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
from ftps_parser import download_3mf_via_ftps, parse_3mf_bytes

logger = logging.getLogger("edge.mqtt")

ZERO_UUID = "00000000000000000000000000000000"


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

    return {
        "printer_serial": printer.serial,
        "printer_name": printer.name,
        "printer_model": printer.model,
        "gcode_state": gcode_state or print_data.get("gcode_state"),
        "last_sync_error": last_sync_error,
        "ams_units": ams_units,
        "slots": slots,
    }


@dataclass
class ActivePrintSession:
    subtask_id: str
    plate_name: str
    gcode_file: str
    started_at_iso: str
    started_at_ts: float
    ams_mapping: list[int] = field(default_factory=list)
    max_progress_pct: int = 0
    start_slot_remains: dict[tuple[str, str], tuple[int, float, dict[str, Any]]] = field(default_factory=dict)
    active_tray_indices: set[int] = field(default_factory=set)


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
        self._latest_slots: list[dict[str, Any]] = []
        self._latest_ams_units: list[dict[str, Any]] = []
        self._active_session: ActivePrintSession | None = None
        self._last_tray_now: int | None = None
        self._reported_runouts: set[str] = set()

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

        # 1. 解析并同步 AMS 全量快照（变化时才上报防刷屏）
        prev_slots_lookup = self._slot_index_lookup()
        prev_tray_now = self._last_tray_now
        snap = extract_ams_payload(
            self.printer,
            print_data,
            gcode_state=self._last_gcode_state,
            last_sync_error=self._last_sync_error,
        )
        if snap is not None:
            self._latest_slots = snap["slots"]
            self._latest_ams_units = snap["ams_units"]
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

        # 3. 检测打印中耗材断料告警（HMS 断料码 / print_error / 自动续料耗尽当前槽位）
        self._detect_filament_runout(print_data, prev_slots_lookup, prev_tray_now)

    def _detect_filament_runout(
        self,
        print_data: dict[str, Any],
        prev_slots_lookup: dict[int, dict[str, Any]],
        prev_tray_now: int | None,
    ) -> None:
        ams_block = print_data.get("ams")
        curr_tray_now = _to_int(ams_block.get("tray_now")) if isinstance(ams_block, dict) else None
        if curr_tray_now is not None and curr_tray_now not in (255, -1):
            self._last_tray_now = curr_tray_now

        # 仅在打印活跃期间（RUNNING / PAUSE）或存在活动打印会话时检测断料，避免待机误判
        if self._last_gcode_state not in ("RUNNING", "PAUSE") and self._active_session is None:
            return

        curr_lookup = self._slot_index_lookup()
        runout_reason: str | None = None
        hms_code_str: str | None = None
        target_slot: dict[str, Any] | None = None

        # A. 检测 print_error 断料错误码（如 07008011 / 07018011 / 03008001）
        print_error_int = _to_int(print_data.get("print_error"))
        if print_error_int and print_error_int > 0:
            err_hex = f"{print_error_int:08X}"
            if re.fullmatch(r"07[0-9A-F]{2}8011", err_hex) or err_hex == "03008001":
                runout_reason = "print_error_runout"
                hms_code_str = err_hex
                active_idx = curr_tray_now if curr_tray_now is not None else prev_tray_now
                if active_idx is not None:
                    target_slot = curr_lookup.get(active_idx) or prev_slots_lookup.get(active_idx)

        # B. 检测 hms 数组中的断料告警码（如 attr=0x07002000 / 0x07008011）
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
                )
                if is_ams_runout:
                    runout_reason = "hms_runout"
                    hms_code_str = f"{attr_hex}-{code_hex}"
                    active_idx = curr_tray_now if curr_tray_now is not None else prev_tray_now
                    if active_idx is not None:
                        target_slot = curr_lookup.get(active_idx) or prev_slots_lookup.get(active_idx)
                    break

        # C. 检测 AMS 自动续料耗尽：打印期间原活跃槽位变为空槽，且切到了同材质同色另一槽位
        if (
            runout_reason is None
            and prev_tray_now is not None
            and curr_tray_now is not None
            and curr_tray_now != prev_tray_now
            and curr_tray_now not in (255, -1)
        ):
            prev_slot_before = prev_slots_lookup.get(prev_tray_now)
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
                target_slot = prev_slot_before

        if runout_reason is None or target_slot is None:
            return

        session_key = self._active_session.subtask_id if self._active_session else "live"
        ident = target_slot.get("tray_uuid") or f"{target_slot.get('ams_id')}:{target_slot.get('slot_id')}"
        dedup_runout = f"{session_key}::{ident}"
        if dedup_runout in self._reported_runouts:
            return

        self._reported_runouts.add(dedup_runout)
        logger.info(
            "[%s] 检测到耗材用完 (%s, code=%s): %s / 槽位%s (UUID=%s)，上报云端置零并回溯纠偏",
            self.printer.name,
            runout_reason,
            hms_code_str,
            target_slot.get("ams_id"),
            target_slot.get("slot_id"),
            target_slot.get("tray_uuid"),
        )
        self.cloud.post_filament_runout(
            {
                "printer_serial": self.printer.serial,
                "tray_uuid": target_slot.get("tray_uuid"),
                "ams_id": target_slot.get("ams_id"),
                "slot_id": target_slot.get("slot_id"),
                "hms_code": hms_code_str,
                "reason": runout_reason,
            },
            enqueue_on_failure=True,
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
        raw_mapping = print_data.get("ams_mapping")
        mapping = [int(x) for x in raw_mapping if _to_int(x) is not None] if isinstance(raw_mapping, list) else []

        # 记录当前活跃槽位（兼容自动续料 Auto-Refill）
        ams_block = print_data.get("ams")
        tray_now = _to_int(ams_block.get("tray_now")) if isinstance(ams_block, dict) else None

        if curr_state == "RUNNING":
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
                    ams_mapping=mapping,
                    max_progress_pct=mc_percent or 0,
                    start_slot_remains=self._capture_remain_snapshot(),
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
                    sess.ams_mapping = mapping
                if mc_percent is not None:
                    sess.max_progress_pct = max(sess.max_progress_pct, mc_percent)

            if self._active_session and tray_now is not None and tray_now not in (255, -1):
                self._active_session.active_tray_indices.add(tray_now)
            return

        # 打印进入终态：FINISH / FAILED
        if curr_state in ("FINISH", "FAILED") and prev_state in ("RUNNING", "PAUSE", "PREPARE"):
            sess = self._active_session or ActivePrintSession(
                subtask_id=subtask_id,
                plate_name=subtask_name or gcode_file or "未命名打印",
                gcode_file=gcode_file,
                started_at_iso=_utc_now_iso(),
                started_at_ts=time.time(),
                ams_mapping=mapping,
                max_progress_pct=mc_percent or (100 if curr_state == "FINISH" else 0),
                start_slot_remains=self._capture_remain_snapshot(),
            )
            if mc_percent is not None:
                sess.max_progress_pct = max(sess.max_progress_pct, mc_percent)
            if mapping:
                sess.ams_mapping = mapping
            if gcode_file and not sess.gcode_file:
                sess.gcode_file = gcode_file
            if subtask_name and (not sess.plate_name or sess.plate_name == "未命名打印"):
                sess.plate_name = subtask_name

            self._finalize_print_session(sess, curr_state)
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

        # 1. 优先通过局域网 FTPS 读取 .3mf 精确克数与缩略图
        if self.printer.ftps_enabled and (sess.gcode_file or sess.plate_name):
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
                parsed = parse_3mf_bytes(raw_3mf, gcode_file=sess.gcode_file, fallback_plate_name=plate_name)
                thumbnail = parsed.thumbnail_data_url
                if parsed.plate_name:
                    plate_name = parsed.plate_name
                for item in parsed.usages:
                    mapped_slot: dict[str, Any] | None = None
                    map_pos = item.filament_index - 1
                    if 0 <= map_pos < len(sess.ams_mapping):
                        global_tray_idx = sess.ams_mapping[map_pos]
                        mapped_slot = slot_lookup.get(global_tray_idx)
                    elif len(parsed.usages) == 1 and len(sess.active_tray_indices) == 1:
                        only_idx = next(iter(sess.active_tray_indices))
                        mapped_slot = slot_lookup.get(only_idx)

                    usages.append(
                        {
                            "ams_id": mapped_slot["ams_id"] if mapped_slot else "",
                            "slot_id": mapped_slot["slot_id"] if mapped_slot else "",
                            "tray_uuid": mapped_slot.get("tray_uuid") if mapped_slot else None,
                            "material": (
                                (mapped_slot.get("sub_brand") or mapped_slot.get("material"))
                                if mapped_slot
                                else None
                            )
                            or item.material,
                            "color_hex": (mapped_slot.get("color_hex") if mapped_slot else None)
                            or item.color_hex,
                            "planned_g": item.used_g,
                        }
                    )
                self._last_sync_error = None
            except Exception as exc:
                self._last_sync_error = f"FTPS 读取 .3mf 失败，已降级为 AMS 估算: {exc}"
                logger.warning("[%s] %s", self.printer.name, self._last_sync_error)
                usage_source = "ams_estimate"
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
