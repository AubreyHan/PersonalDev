#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "paho-mqtt>=2.1.0",
# ]
# ///
"""
拓竹 P3C / AMS 3P 局域网 MQTT 探测与耗材读取验证脚本

用法示例:
  1) 命令行直接传参（推荐首次测试）:
     uv run FilamentManager/probe_p3c_mqtt.py --ip 192.168.1.100 --serial 01P... --access-code 12345678

  2) 仅抓取首包完整 AMS 状态后退出（方便快速核对字段）:
     uv run FilamentManager/probe_p3c_mqtt.py --ip 192.168.1.100 --serial 01P... --access-code 12345678 --once

  3) 使用环境变量或 FilamentManager/.env 文件（避免命令行留痕）:
     BAMBU_IP=192.168.1.100 BAMBU_SERIAL=01P... BAMBU_ACCESS_CODE=12345678 uv run FilamentManager/probe_p3c_mqtt.py

  4) 本地离线自检（不连打印机，用模拟的 P3C + AMS 3P 报文验证解析与出入库事件）:
     uv run FilamentManager/probe_p3c_mqtt.py --self-test
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import signal
import ssl
import sys
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import paho.mqtt.client as mqtt

ZERO_UUID = "00000000000000000000000000000000"
SCRIPT_DIR = Path(__file__).resolve().parent


@dataclass
class TraySnapshot:
    printer_name: str
    ams_id: str
    slot_id: str
    tray_uuid: str
    tag_uid: str
    tray_type: str
    tray_sub_brands: str
    tray_info_idx: str
    tray_color: str
    tray_weight: int | None
    remain: int | None
    nozzle_temp_min: str
    nozzle_temp_max: str
    drying_temp: str
    drying_time: str
    bed_temp: str

    @property
    def is_empty(self) -> bool:
        return not self.tray_type and not self.tray_color and not self.has_valid_rfid

    @property
    def has_valid_rfid(self) -> bool:
        return bool(self.tray_uuid) and self.tray_uuid != ZERO_UUID

    @property
    def location_str(self) -> str:
        return f"{self.printer_name} / {self.ams_id} / 槽位{self.slot_id}"

    @property
    def estimated_grams(self) -> str:
        if self.tray_weight and self.remain is not None and self.remain >= 0:
            grams = round(self.tray_weight * self.remain / 100)
            return f"{self.remain}% (~{grams}g / {self.tray_weight}g)"
        if self.remain is not None and self.remain >= 0:
            return f"{self.remain}%"
        if self.tray_weight:
            return f"未知 (标称 {self.tray_weight}g)"
        return "未知"


def load_dotenv(env_path: Path) -> None:
    """轻量读取 .env 文件，不覆盖已有环境变量。"""
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def to_int(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        return int(val)
    except (ValueError, TypeError):
        return None


def parse_tray(printer_name: str, ams_label: str, raw: dict[str, Any], fallback_slot: str) -> TraySnapshot:
    slot_raw = raw.get("id", fallback_slot)
    # Bambu tray id 通常从 "0" 开始，展示为从 1 开始的槽位号
    slot_num = to_int(slot_raw)
    slot_display = str(slot_num + 1) if slot_num is not None else str(slot_raw)

    return TraySnapshot(
        printer_name=printer_name,
        ams_id=ams_label,
        slot_id=slot_display,
        tray_uuid=str(raw.get("tray_uuid") or "").strip().upper(),
        tag_uid=str(raw.get("tag_uid") or "").strip().upper(),
        tray_type=str(raw.get("tray_type") or "").strip(),
        tray_sub_brands=str(raw.get("tray_sub_brands") or "").strip(),
        tray_info_idx=str(raw.get("tray_info_idx") or "").strip(),
        tray_color=str(raw.get("tray_color") or "").strip().upper(),
        tray_weight=to_int(raw.get("tray_weight")),
        remain=to_int(raw.get("remain")),
        nozzle_temp_min=str(raw.get("nozzle_temp_min") or ""),
        nozzle_temp_max=str(raw.get("nozzle_temp_max") or ""),
        drying_temp=str(raw.get("drying_temp") or ""),
        drying_time=str(raw.get("drying_time") or ""),
        bed_temp=str(raw.get("bed_temp") or ""),
    )


def extract_all_trays(printer_name: str, print_data: dict[str, Any]) -> tuple[list[TraySnapshot], list[dict[str, Any]]]:
    """
    兼容解析所有 AMS 单元（含 P3C 的 AMS 3P 7槽位 / 传统 4槽位 / AMS HT 1槽位）以及外挂料架 vt_tray / vir_slot。
    返回: (trays, ams_meta_list)
    """
    trays: list[TraySnapshot] = []
    ams_metas: list[dict[str, Any]] = []

    ams_block = print_data.get("ams")
    if isinstance(ams_block, dict):
        ams_units = ams_block.get("ams")
        if isinstance(ams_units, list):
            for idx, unit in enumerate(ams_units):
                if not isinstance(unit, dict):
                    continue
                unit_id = str(unit.get("id", idx))
                raw_trays = unit.get("tray") or []
                tray_count = len(raw_trays) if isinstance(raw_trays, list) else 0
                ams_label = f"AMS-{unit_id}"
                ams_metas.append(
                    {
                        "ams_label": ams_label,
                        "id": unit_id,
                        "slot_count": tray_count,
                        "humidity": unit.get("humidity"),
                        "humidity_raw": unit.get("humidity_raw"),
                        "temp": unit.get("temp"),
                        "dry_time": unit.get("dry_time"),
                    }
                )
                if isinstance(raw_trays, list):
                    for t_idx, raw_tray in enumerate(raw_trays):
                        if isinstance(raw_tray, dict):
                            trays.append(parse_tray(printer_name, ams_label, raw_tray, str(t_idx)))

    # 外挂料架（传统机型 vt_tray；多头机型可能存在 vir_slot 数组）
    vt_tray = print_data.get("vt_tray")
    if isinstance(vt_tray, dict):
        trays.append(parse_tray(printer_name, "外挂料架", vt_tray, "0"))

    vir_slot = print_data.get("vir_slot")
    if isinstance(vir_slot, list):
        for v_idx, raw_v in enumerate(vir_slot):
            if isinstance(raw_v, dict):
                trays.append(parse_tray(printer_name, "外挂/虚拟槽", raw_v, str(v_idx)))

    return trays, ams_metas


def print_snapshot_table(trays: list[TraySnapshot], ams_metas: list[dict[str, Any]]) -> None:
    now = datetime.now().strftime("%H:%M:%S")
    print(f"\n==================== AMS 状态快照 [{now}] ====================")
    if ams_metas:
        for m in ams_metas:
            hum = m.get("humidity_raw") or m.get("humidity") or "-"
            temp = m.get("temp") or "-"
            dry = m.get("dry_time")
            dry_txt = f" | 烘干剩余: {dry}min" if dry else ""
            print(
                f"  [{m['ams_label']}] 槽位数: {m['slot_count']} | 湿度: {hum} | 温度: {temp}°C{dry_txt}"
            )
    else:
        print("  (当前报文未包含 ams.ams 单元数组)")

    print("-" * 108)
    print(f"{'位置 (打印机/AMS/槽位)':<26} {'RFID状态':<10} {'tray_uuid':<34} {'材质/子系列':<18} {'颜色RGBA':<10} {'余量估算'}")
    print("-" * 108)

    for t in trays:
        if t.is_empty:
            rfid_tag = "空槽"
            uuid_disp = "-"
            mat_disp = "-"
            color_disp = "-"
            rem_disp = "-"
        else:
            rfid_tag = "官方RFID" if t.has_valid_rfid else "无RFID"
            uuid_disp = t.tray_uuid if t.has_valid_rfid else "(无)"
            mat_disp = t.tray_sub_brands or t.tray_type or "未知"
            color_disp = f"#{t.tray_color}" if t.tray_color else "-"
            rem_disp = t.estimated_grams

        print(f"{t.location_str:<26} {rfid_tag:<10} {uuid_disp:<34} {mat_disp:<18} {color_disp:<10} {rem_disp}")

        if not t.is_empty:
            extra = []
            if t.nozzle_temp_min or t.nozzle_temp_max:
                extra.append(f"喷嘴:{t.nozzle_temp_min}~{t.nozzle_temp_max}°C")
            if t.bed_temp:
                extra.append(f"热床:{t.bed_temp}°C")
            if t.drying_temp or t.drying_time:
                extra.append(f"烘干:{t.drying_temp}°C/{t.drying_time}h")
            if t.tray_info_idx:
                extra.append(f"配置码:{t.tray_info_idx}")
            if t.tag_uid and t.tag_uid != "0000000000000000":
                extra.append(f"tag_uid:{t.tag_uid}")
            if extra:
                print(f"    └─ {' | '.join(extra)}")
    print("=" * 108)


class InMemoryTracker:
    """用于在命令行实时模拟：AMS 放入入库 / 换槽 / 取出归位（无/无/无）的状态流转。"""

    def __init__(self) -> None:
        # key: tray_uuid -> dict
        self.spools: dict[str, dict[str, Any]] = {}
        # key: (ams_id, slot_id) -> tray_uuid
        self.slot_map: dict[tuple[str, str], str] = {}

    def apply_snapshot(self, trays: list[TraySnapshot]) -> list[str]:
        events: list[str] = []
        seen_slots: set[tuple[str, str]] = set()

        for t in trays:
            slot_key = (t.ams_id, t.slot_id)
            seen_slots.add(slot_key)
            prev_uuid = self.slot_map.get(slot_key)

            if t.has_valid_rfid:
                uuid = t.tray_uuid
                # 若原槽位里的旧卷被换走
                if prev_uuid and prev_uuid != uuid:
                    old = self.spools.get(prev_uuid)
                    if old and old["slot_key"] == slot_key:
                        old["location"] = ("无", "无", "无")
                        old["slot_key"] = None
                        old["status"] = "已拆封"
                        events.append(f"[取出] {old['code']} ({old['material']}) 位置 -> 无/无/无，状态 -> 已拆封")

                if uuid not in self.spools:
                    code = f"SP-{len(self.spools) + 1:03d}"
                    self.spools[uuid] = {
                        "code": code,
                        "tray_uuid": uuid,
                        "material": t.tray_sub_brands or t.tray_type,
                        "color": t.tray_color,
                        "status": "使用中",
                        "location": (t.printer_name, t.ams_id, t.slot_id),
                        "slot_key": slot_key,
                        "remain": t.remain,
                    }
                    events.append(
                        f"[自动入库] {code} | {t.tray_sub_brands or t.tray_type} #{t.tray_color} | "
                        f"UUID={uuid} | 位置={t.location_str} | 状态=使用中"
                    )
                else:
                    rec = self.spools[uuid]
                    new_loc = (t.printer_name, t.ams_id, t.slot_id)
                    if rec["location"] != new_loc or rec["status"] != "使用中":
                        old_loc_str = "/".join(rec["location"])
                        rec["location"] = new_loc
                        rec["slot_key"] = slot_key
                        rec["status"] = "使用中"
                        events.append(
                            f"[位置更新] {rec['code']} ({rec['material']}) {old_loc_str} -> {t.location_str}，状态 -> 使用中"
                        )
                    if rec["remain"] != t.remain:
                        events.append(f"[余量变化] {rec['code']} {rec['remain']}% -> {t.remain}%")
                        rec["remain"] = t.remain

                self.slot_map[slot_key] = uuid
            else:
                # 当前槽位为空或变为无 RFID，且之前有官方 RFID 卷
                if prev_uuid:
                    old = self.spools.get(prev_uuid)
                    if old and old["slot_key"] == slot_key:
                        old["location"] = ("无", "无", "无")
                        old["slot_key"] = None
                        old["status"] = "已拆封"
                        events.append(f"[取出] {old['code']} ({old['material']}) 位置 -> 无/无/无，状态 -> 已拆封")
                    self.slot_map.pop(slot_key, None)

        return events


def run_self_test() -> None:
    """使用模拟的 P3C + AMS 3P (7槽位) MQTT 报文离线验证解析和进出槽位状态机。"""
    print("正在执行离线自检（模拟拓竹 P3C + AMS 3P 7槽位报文）...")
    sample_1 = {
        "print": {
            "gcode_state": "IDLE",
            "ams": {
                "ams": [
                    {
                        "id": "0",
                        "humidity": "2",
                        "humidity_raw": "24",
                        "temp": "26.5",
                        "tray": [
                            {
                                "id": "0",
                                "tray_uuid": "A1B2C3D4E5F60001A1B2C3D4E5F60001",
                                "tag_uid": "0411223344556677",
                                "tray_type": "PETG-HF",
                                "tray_sub_brands": "PETG HF",
                                "tray_info_idx": "GFG02",
                                "tray_color": "000000FF",
                                "tray_weight": "1000",
                                "remain": 86,
                                "nozzle_temp_min": "230",
                                "nozzle_temp_max": "260",
                                "drying_temp": "65",
                                "drying_time": "8",
                                "bed_temp": "70",
                            },
                            {
                                "id": "1",
                                "tray_uuid": "B2C3D4E5F60002B2C3D4E5F600020002",
                                "tag_uid": "048899AABBCCDDEE",
                                "tray_type": "PLA",
                                "tray_sub_brands": "PLA Matte",
                                "tray_info_idx": "GFA01",
                                "tray_color": "FFFFFFFF",
                                "tray_weight": "1000",
                                "remain": 100,
                                "nozzle_temp_min": "190",
                                "nozzle_temp_max": "230",
                                "drying_temp": "55",
                                "drying_time": "8",
                                "bed_temp": "55",
                            },
                            {"id": "2", "tray_uuid": ZERO_UUID, "tray_type": "PLA", "tray_color": "FF5500FF", "remain": -1},
                            {"id": "3"},
                            {"id": "4"},
                            {"id": "5"},
                            {"id": "6"},
                        ],
                    }
                ]
            },
        }
    }

    tracker = InMemoryTracker()
    trays1, metas1 = extract_all_trays("P3C", sample_1["print"])
    print_snapshot_table(trays1, metas1)
    for ev in tracker.apply_snapshot(trays1):
        print("  ->", ev)

    # 模拟将槽位 1 的 PETG-HF 取出并放到槽位 5，槽位 2 的 PLA Matte 取出
    print("\n模拟动作：槽位1 移到槽位5，槽位2 取出...")
    sample_2 = json.loads(json.dumps(sample_1))
    petg = sample_2["print"]["ams"]["ams"][0]["tray"][0]
    petg_moved = dict(petg, id="4")
    sample_2["print"]["ams"]["ams"][0]["tray"][0] = {"id": "0"}
    sample_2["print"]["ams"]["ams"][0]["tray"][1] = {"id": "1"}
    sample_2["print"]["ams"]["ams"][0]["tray"][4] = petg_moved

    trays2, metas2 = extract_all_trays("P3C", sample_2["print"])
    for ev in tracker.apply_snapshot(trays2):
        print("  ->", ev)

    assert tracker.spools["A1B2C3D4E5F60001A1B2C3D4E5F60001"]["location"] == ("P3C", "AMS-0", "5")
    assert tracker.spools["B2C3D4E5F60002B2C3D4E5F600020002"]["location"] == ("无", "无", "无")
    assert tracker.spools["B2C3D4E5F60002B2C3D4E5F600020002"]["status"] == "已拆封"
    print("\n离线自检通过！")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="拓竹 P3C / AMS 3P 局域网 MQTT 探测与耗材读取脚本")
    parser.add_argument("--ip", help="打印机局域网 IP（或环境变量 BAMBU_IP）")
    parser.add_argument("--serial", help="打印机序列号 SN（或环境变量 BAMBU_SERIAL）")
    parser.add_argument("--access-code", help="打印机局域网访问码 Access Code（或环境变量 BAMBU_ACCESS_CODE）")
    parser.add_argument("--name", default="P3C", help="打印机显示名称，默认 P3C")
    parser.add_argument("--once", action="store_true", help="抓取到首包包含 AMS 数据的报文后即退出")
    parser.add_argument("--timeout", type=int, default=20, help="等待首包 AMS 数据的超时秒数（仅 --once 模式生效，默认 20）")
    parser.add_argument(
        "--dump",
        default=str(SCRIPT_DIR / "p3c_raw_report.json"),
        help="将首次收到的完整含 AMS 原始报文保存到指定 JSON 文件（传空字符串可禁用）",
    )
    parser.add_argument("--self-test", action="store_true", help="运行离线模拟自检，不连接真实打印机")
    return parser.parse_args()


def main() -> None:
    load_dotenv(SCRIPT_DIR / ".env")
    args = parse_args()

    if args.self_test:
        run_self_test()
        return

    ip = args.ip or os.environ.get("BAMBU_IP") or input("请输入拓竹 P3C 局域网 IP: ").strip()
    serial = args.serial or os.environ.get("BAMBU_SERIAL") or input("请输入打印机序列号 (SN): ").strip()
    access_code = (
        args.access_code
        or os.environ.get("BAMBU_ACCESS_CODE")
        or getpass.getpass("请输入局域网访问码 (Access Code，输入时隐藏): ").strip()
    )

    if not (ip and serial and access_code):
        print("错误：IP、序列号和访问码均不能为空。", file=sys.stderr)
        sys.exit(1)

    topic_report = f"device/{serial}/report"
    topic_request = f"device/{serial}/request"

    tracker = InMemoryTracker()
    state = {
        "got_ams": False,
        "dumped": False,
        "last_sig": None,
        "stop": False,
        "seen_keys": set(),
        "msg_count": 0,
        "last_raw": None,
    }

    def on_connect(client: mqtt.Client, userdata: Any, flags: Any, reason_code: Any, properties: Any = None) -> None:
        if reason_code == 0 or str(reason_code) == "Success":
            print(f"[已连接] 成功连接 {args.name} ({ip}:8883)")
            client.subscribe(topic_report)
            print(f"[已订阅] {topic_report}")
            pushall_payload = {"pushing": {"sequence_id": "0", "command": "pushall"}}
            client.publish(topic_request, json.dumps(pushall_payload))
            print("[已发送] pushall 指令，等待打印机上报 AMS 3P 完整状态...")
        else:
            print(f"[连接失败] reason_code={reason_code}（请检查 Access Code 是否正确）", file=sys.stderr)
            state["stop"] = True

    def on_disconnect(client: mqtt.Client, userdata: Any, flags: Any, reason_code: Any, properties: Any = None) -> None:
        if not state["stop"]:
            print(f"[连接断开] reason_code={reason_code}（已保护当前库存位置，不清空在机状态）")

    def on_message(client: mqtt.Client, userdata: Any, msg: mqtt.MQTTMessage) -> None:
        try:
            payload = json.loads(msg.payload.decode("utf-8"))
        except Exception as exc:
            print(f"[警告] JSON 解析失败: {exc}")
            return

        print_data = payload.get("print")
        state["msg_count"] += 1
        state["last_raw"] = payload
        if not isinstance(print_data, dict):
            state["seen_keys"].update(payload.keys())
            return

        state["seen_keys"].update(print_data.keys())
        has_ams_section = "ams" in print_data or "vt_tray" in print_data or "vir_slot" in print_data
        if not has_ams_section:
            return

        trays, ams_metas = extract_all_trays(args.name, print_data)
        if not trays and not ams_metas:
            return

        if args.dump and not state["dumped"]:
            dump_path = Path(args.dump)
            dump_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"[已保存] 原始完整报文已写入: {dump_path}")
            state["dumped"] = True

        # 仅在首包或槽位关键数据发生变化时刷新表格，避免刷屏
        sig = json.dumps(
            [
                (t.ams_id, t.slot_id, t.tray_uuid, t.tray_type, t.tray_sub_brands, t.tray_color, t.remain)
                for t in trays
            ],
            ensure_ascii=False,
        )
        events = tracker.apply_snapshot(trays)

        if not state["got_ams"] or sig != state["last_sig"]:
            print_snapshot_table(trays, ams_metas)
            for ev in events:
                print(f"  >>> {ev}")
            state["last_sig"] = sig
            state["got_ams"] = True
            if not args.once:
                print("\n[实时监听中] 你可以尝试在 AMS 中放入或取出耗材来测试自动识别与归位，按 Ctrl+C 退出...")

        if args.once and state["got_ams"]:
            state["stop"] = True

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    client.username_pw_set(username="bblp", password=access_code)
    client.tls_set(cert_reqs=ssl.CERT_NONE, tls_version=ssl.PROTOCOL_TLS_CLIENT)
    client.tls_insecure_set(True)
    client.on_connect = on_connect
    client.on_disconnect = on_disconnect
    client.on_message = on_message

    def handle_sigint(signum: int, frame: Any) -> None:
        state["stop"] = True

    signal.signal(signal.SIGINT, handle_sigint)

    print(f"[连接中] 正在连接 {args.name} ({ip}:8883)...")
    try:
        client.connect(ip, 8883, keepalive=60)
    except Exception as exc:
        print(f"[网络错误] 无法连接到 {ip}:8883 -> {exc}", file=sys.stderr)
        print("排查建议：1) 确认打印机与电脑在同一局域网；2) 确认打印机已开机且 IP 正确。", file=sys.stderr)
        sys.exit(2)

    client.loop_start()
    start_ts = time.time()
    try:
        while not state["stop"]:
            if args.once and not state["got_ams"] and (time.time() - start_ts) > args.timeout:
                print(
                    f"[超时] 等待 {args.timeout} 秒未收到标准 AMS 报文（共收到 {state['msg_count']} 条消息）。",
                    file=sys.stderr,
                )
                if state["msg_count"] == 0:
                    print("请检查打印机序列号 (SN) 是否填写正确（区分大小写）。", file=sys.stderr)
                else:
                    print(f"已收到的字段 keys: {sorted(state['seen_keys'])}", file=sys.stderr)
                    if args.dump and state["last_raw"] is not None:
                        dump_path = Path(args.dump)
                        dump_path.write_text(
                            json.dumps(state["last_raw"], ensure_ascii=False, indent=2),
                            encoding="utf-8",
                        )
                        print(f"已将最近一条原始报文保存至 {dump_path} 供排查新机型字段结构。", file=sys.stderr)
                break
            time.sleep(0.2)
    finally:
        client.loop_stop()
        client.disconnect()
        print("[已退出]")


if __name__ == "__main__":
    main()
