from __future__ import annotations

import io
import zipfile
from typing import Any

import httpx

from cloud_client import CloudClient
from config import CloudConfig, PrinterConfig, load_config
from mqtt_worker import PrinterMqttWorker, build_dedup_key, extract_ams_payload

UUID_BLACK = "A1B2C3D4E5F60001A1B2C3D4E5F60001"
UUID_WHITE = "B2C3D4E5F60002B2C3D4E5F600020002"
ZERO_UUID = "00000000000000000000000000000000"


def _make_printer() -> PrinterConfig:
    return PrinterConfig(
        name="P3C",
        model="P3C",
        ip="192.168.1.21",
        serial="331L9A01B6B0709682",
        access_code="fd15b892",
    )


def _make_p3c_report(
    gcode_state: str = "IDLE",
    remain_slot1: int = 86,
    remain_slot2: int = 92,
    extra_print: dict[str, Any] | None = None,
) -> dict[str, Any]:
    print_body: dict[str, Any] = {
        "gcode_state": gcode_state,
        "ams": {
            "ams": [
                {
                    "id": "0",
                    "temp": "26.5",
                    "humidity_raw": "24",
                    "dry_time": 0,
                    "tray": [
                        {
                            "id": "0",
                            "tray_uuid": UUID_BLACK,
                            "tray_type": "PETG",
                            "tray_sub_brands": "PETG HF",
                            "tray_color": "000000FF",
                            "tray_weight": "1000",
                            "remain": remain_slot1,
                            "nozzle_temp_min": "230",
                            "nozzle_temp_max": "260",
                            "bed_temp": "70",
                            "drying_temp": "65",
                            "drying_time": "8",
                        },
                        {
                            "id": "1",
                            "tray_uuid": UUID_WHITE,
                            "tray_type": "PLA",
                            "tray_sub_brands": "PLA Matte",
                            "tray_color": "FFFFFFFF",
                            "tray_weight": "1000",
                            "remain": remain_slot2,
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
    if extra_print:
        print_body.update(extra_print)
    return {"print": print_body}


def _make_3mf_bytes(used_g_1: float = 42.35, used_g_2: float = 12.05) -> bytes:
    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="name" value="P3C_Test_Model"/>
    <filament id="1" type="PETG-HF" color="#000000" used_m="14.1" used_g="{used_g_1}"/>
    <filament id="2" type="PLA Matte" color="#FFFFFF" used_m="4.0" used_g="{used_g_2}"/>
  </plate>
</config>"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("Metadata/slice_info.config", xml.encode("utf-8"))
    return buf.getvalue()


def test_extract_ams_payload_parses_7_slot_ams_3p():
    printer = _make_printer()
    report = _make_p3c_report()
    payload = extract_ams_payload(printer, report["print"])
    assert payload is not None
    assert payload["printer_serial"] == "331L9A01B6B0709682"
    assert len(payload["ams_units"]) == 1
    assert payload["ams_units"][0]["slot_count"] == 7
    assert len(payload["slots"]) == 7
    assert payload["slots"][0]["slot_id"] == "1"
    assert payload["slots"][0]["tray_uuid"] == UUID_BLACK
    assert payload["slots"][2]["is_empty"] is False
    assert payload["slots"][3]["is_empty"] is True


def test_worker_dedupes_snapshots_and_reports_3mf_print_job_on_finish():
    posted: list[tuple[str, dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        import json

        posted.append((request.url.path, json.loads(request.content.decode("utf-8"))))
        return httpx.Response(200, json={"ok": True})

    http_client = httpx.Client(base_url="https://example.workers.dev", transport=httpx.MockTransport(handler))
    cloud = CloudClient(CloudConfig(base_url="https://example.workers.dev", api_token="tok"), http_client=http_client)
    worker = PrinterMqttWorker(
        printer=_make_printer(),
        cloud=cloud,
        ftps_loader=lambda ip, code, gfile, port: _make_3mf_bytes(42.35, 12.05),
    )

    # Same IDLE snapshot twice -> only posted once
    worker.handle_report_payload(_make_p3c_report("IDLE"))
    worker.handle_report_payload(_make_p3c_report("IDLE"))
    assert [p[0] for p in posted] == ["/api/ingest/ams-snapshot"]

    # Transition to RUNNING with ams_mapping [0, 1] (slot 1 and slot 2)
    worker.handle_report_payload(
        _make_p3c_report(
            "RUNNING",
            extra_print={
                "subtask_id": "998877",
                "subtask_name": "TestHolder",
                "gcode_file": "/cache/TestHolder_plate_1.3mf",
                "ams_mapping": [0, 1],
                "mc_percent": 55,
            },
        )
    )

    # Transition to FINISH -> triggers FTPS parse and posts /api/ingest/print-job
    worker.handle_report_payload(
        _make_p3c_report(
            "FINISH",
            extra_print={
                "subtask_id": "998877",
                "gcode_file": "/cache/TestHolder_plate_1.3mf",
                "mc_percent": 100,
            },
        )
    )

    job_posts = [body for path, body in posted if path == "/api/ingest/print-job"]
    assert len(job_posts) == 1
    job = job_posts[0]
    assert job["dedup_key"] == "331L9A01B6B0709682:998877"
    assert job["status"] == "finished"
    assert job["usage_source"] == "3mf"
    assert job["plate_name"] == "P3C_Test_Model"
    assert len(job["usages"]) == 2
    assert job["usages"][0]["tray_uuid"] == UUID_BLACK
    assert job["usages"][0]["planned_g"] == 42.35
    assert job["usages"][1]["tray_uuid"] == UUID_WHITE
    assert job["usages"][1]["planned_g"] == 12.05


def test_worker_falls_back_to_ams_estimate_when_ftps_fails_and_passes_failed_progress():
    posted: list[tuple[str, dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        import json

        posted.append((request.url.path, json.loads(request.content.decode("utf-8"))))
        return httpx.Response(200, json={"ok": True})

    def failing_ftps(ip: str, code: str, gfile: str, port: int) -> bytes:
        raise TimeoutError("FTPS connection refused")

    http_client = httpx.Client(base_url="https://example.workers.dev", transport=httpx.MockTransport(handler))
    cloud = CloudClient(CloudConfig(base_url="https://example.workers.dev", api_token="tok"), http_client=http_client)
    worker = PrinterMqttWorker(printer=_make_printer(), cloud=cloud, ftps_loader=failing_ftps)

    worker.handle_report_payload(_make_p3c_report("IDLE", remain_slot1=80))
    worker.handle_report_payload(
        _make_p3c_report(
            "RUNNING",
            remain_slot1=80,
            extra_print={
                "subtask_id": "554433",
                "subtask_name": "FailedPart",
                "gcode_file": "/cache/FailedPart.3mf",
                "mc_percent": 40,
            },
        )
    )
    # Fails at 40% while slot 1 remain dropped from 80% -> 76% (= 40g estimate)
    worker.handle_report_payload(
        _make_p3c_report(
            "FAILED",
            remain_slot1=76,
            extra_print={"subtask_id": "554433", "gcode_file": "/cache/FailedPart.3mf", "mc_percent": 40},
        )
    )

    job_posts = [body for path, body in posted if path == "/api/ingest/print-job"]
    assert len(job_posts) == 1
    job = job_posts[0]
    assert job["status"] == "failed"
    assert job["progress_pct"] == 40
    assert job["usage_source"] == "ams_estimate"
    assert len(job["usages"]) == 1
    assert job["usages"][0]["tray_uuid"] == UUID_BLACK
    assert job["usages"][0]["planned_g"] == 40.0


def test_cloud_client_memory_retry_queue_recovers_after_outage():
    state = {"fail": True, "received": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if state["fail"]:
            return httpx.Response(503, text="temporarily unavailable")
        state["received"] += 1
        return httpx.Response(201, json={"ok": True})

    http_client = httpx.Client(base_url="https://example.workers.dev", transport=httpx.MockTransport(handler))
    cloud = CloudClient(CloudConfig(base_url="https://example.workers.dev", api_token="tok"), http_client=http_client)

    ok, err = cloud.post_print_job({"dedup_key": "k1"})
    assert ok is False and err is not None
    assert cloud.pending_retries == 1

    # Network recovers -> flush_retries delivers queued job
    state["fail"] = False
    sent = cloud.flush_retries(now=10**12)
    assert sent == 1
    assert cloud.pending_retries == 0
    assert state["received"] == 1


def test_build_dedup_key_and_yaml_env_expansion(tmp_path, monkeypatch):
    assert build_dedup_key("SN1", "12345", "/a.3mf", 1700000100) == "SN1:12345"
    # Without subtask_id, timestamps inside same 5-minute bucket yield identical dedup_key
    k1 = build_dedup_key("SN1", "0", "/a.3mf", 1700000100)
    k2 = build_dedup_key("SN1", "", "/a.3mf", 1700000200)
    assert k1 == k2

    monkeypatch.setenv("TEST_CLOUD_URL", "https://fm.example.workers.dev")
    monkeypatch.setenv("TEST_TOKEN", "secret-tok")
    monkeypatch.setenv("TEST_ACCESS", "fd15b892")
    cfg_file = tmp_path / "config.yaml"
    cfg_file.write_text(
        """
cloud:
  base_url: "${TEST_CLOUD_URL}"
  api_token: "${TEST_TOKEN}"
printers:
  - name: "P3C"
    model: "P3C"
    ip: "192.168.1.21"
    serial: "331L9A01B6B0709682"
    access_code: "${TEST_ACCESS}"
""",
        encoding="utf-8",
    )
    cfg = load_config(cfg_file)
    assert cfg.cloud.base_url == "https://fm.example.workers.dev"
    assert cfg.printers[0].access_code == "fd15b892"
    assert cfg.pushall_interval_sec == 300


def test_periodic_pushall_triggers_after_interval():
    published: list[tuple[str, str]] = []

    class DummyMqtt:
        def publish(self, topic: str, payload: str) -> None:
            published.append((topic, payload))

    cloud = CloudClient(CloudConfig(base_url="https://example.workers.dev", api_token="tok"))
    worker = PrinterMqttWorker(printer=_make_printer(), cloud=cloud, pushall_interval_sec=300)
    worker._client = DummyMqtt()  # type: ignore[assignment]
    worker._connected = True

    # 首次连接发送一次 (t=1000)
    assert worker.request_pushall(now=1000.0) is True
    assert len(published) == 1

    # 未到 300 秒不重复发 (t=1200)
    assert worker.maybe_request_periodic_pushall(now=1200.0) is False
    assert len(published) == 1

    # 到达 300 秒自动触发一次兜底 pushall (t=1305)
    assert worker.maybe_request_periodic_pushall(now=1305.0) is True
    assert len(published) == 2
    assert published[1][0] == "device/331L9A01B6B0709682/request"
    assert '"pushall"' in published[1][1]
    cloud.close()


def test_worker_detects_filament_runout_via_print_error_and_settles_immediately_without_double_deduct():
    posted: list[tuple[str, dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        import json

        posted.append((request.url.path, json.loads(request.content.decode("utf-8"))))
        return httpx.Response(200, json={"ok": True})

    http_client = httpx.Client(base_url="https://example.workers.dev", transport=httpx.MockTransport(handler))
    cloud = CloudClient(CloudConfig(base_url="https://example.workers.dev", api_token="tok"), http_client=http_client)
    worker = PrinterMqttWorker(
        printer=_make_printer(),
        cloud=cloud,
        ftps_loader=lambda ip, code, gfile, port: _make_3mf_bytes(200.0, 0.0),
    )

    # Start printing with slot 1 active (tray_now = 0)
    running_msg = _make_p3c_report(
        "RUNNING",
        extra_print={
            "subtask_id": "runout-job-1",
            "gcode_file": "/cache/a.3mf",
            "ams_mapping": [0],
            "mc_percent": 65,
        },
    )
    running_msg["print"]["ams"]["tray_now"] = "0"
    worker.handle_report_payload(running_msg)

    # Printer pauses with AMS filament runout print_error = 0x07008011 -> settles 130g IMMEDIATELY
    runout_msg = _make_p3c_report(
        "PAUSE",
        extra_print={
            "subtask_id": "runout-job-1",
            "print_error": 0x07008011,
            "mc_percent": 65,
        },
    )
    runout_msg["print"]["ams"]["tray_now"] = "0"
    runout_msg["print"]["ams"]["ams"][0]["tray"][0] = {"id": "0"}
    worker.handle_report_payload(runout_msg)
    # Second identical runout frame must be deduplicated
    worker.handle_report_payload(runout_msg)

    runouts = [body for path, body in posted if path == "/api/ingest/filament-runout"]
    assert len(runouts) == 1
    assert runouts[0]["tray_uuid"] == UUID_BLACK
    assert runouts[0]["hms_code"] == "07008011"
    assert runouts[0]["reason"] == "print_error_runout"
    assert runouts[0]["consumed_g_before_runout"] == 130.0
    assert runouts[0]["runout_dedup_key"]

    # User cancels print (FAILED at 65%) -> print-job marks UUID_BLACK usage as already_deducted=True
    failed_msg = _make_p3c_report(
        "FAILED",
        extra_print={"subtask_id": "runout-job-1", "mc_percent": 65},
    )
    failed_msg["print"]["ams"]["ams"][0]["tray"][0] = {"id": "0"}
    worker.handle_report_payload(failed_msg)

    jobs = [body for path, body in posted if path == "/api/ingest/print-job"]
    assert len(jobs) == 1
    assert len(jobs[0]["usages"]) == 1
    assert jobs[0]["usages"][0]["tray_uuid"] == UUID_BLACK
    assert jobs[0]["usages"][0]["used_g"] == 130.0
    assert jobs[0]["usages"][0]["already_deducted"] is True
    assert jobs[0]["usages"][0]["runout_dedup_key"] == runouts[0]["runout_dedup_key"]
    cloud.close()


def test_worker_mid_print_auto_refill_uses_exact_gcode_layers_and_settles_at_handover():
    posted: list[tuple[str, dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        import json

        posted.append((request.url.path, json.loads(request.content.decode("utf-8"))))
        return httpx.Response(200, json={"ok": True})

    # Asymmetric G-code: total 200g, layers 1-2 use 140mm (70% -> 140g!) even though mc_percent is only 50%!
    def make_single_color_3mf_with_gcode() -> bytes:
        xml = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="name" value="AutoRefill_Big_Part"/>
    <filament id="1" type="PLA Matte" color="#0078BF" used_m="60.0" used_g="200.0"/>
  </plate>
</config>"""
        gcode = """M83
M620 S0A
; CHANGE_LAYER
; layer num/total_layer_count: 1/4
G1 X10 Y10 E80.0
; CHANGE_LAYER
; layer num/total_layer_count: 2/4
G1 X20 Y20 E60.0
; CHANGE_LAYER
; layer num/total_layer_count: 3/4
G1 X30 Y30 E30.0
; CHANGE_LAYER
; layer num/total_layer_count: 4/4
G1 X40 Y40 E30.0
"""
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("Metadata/slice_info.config", xml.encode("utf-8"))
            zf.writestr("Metadata/plate_1.gcode", gcode.encode("utf-8"))
        return buf.getvalue()

    uuid_sp002 = "365DF55F218D4FE582027F25183AE8E3"
    uuid_sp001 = "338111B03DD0415689D5DACCC42E334A"

    def make_blue_report(
        gcode_state: str,
        tray_now: str,
        slot1_empty: bool = False,
        mc_percent: int = 0,
        layer_num: int = 1,
    ) -> dict[str, Any]:
        slot1 = (
            {"id": "0"}
            if slot1_empty
            else {
                "id": "0",
                "tray_uuid": uuid_sp002,
                "tray_type": "PLA",
                "tray_sub_brands": "PLA Matte",
                "tray_color": "0078BFFF",
                "tray_weight": "1000",
                "remain": 86,
            }
        )
        slot3 = {
            "id": "2",
            "tray_uuid": uuid_sp001,
            "tray_type": "PLA",
            "tray_sub_brands": "PLA Matte",
            "tray_color": "0078BFFF",
            "tray_weight": "1000",
            "remain": 22,
        }
        return {
            "print": {
                "gcode_state": gcode_state,
                "subtask_id": "autorefill-001",
                "subtask_name": "AutoRefill_Big_Part",
                "gcode_file": "/data/Metadata/plate_1.gcode",
                "ams_mapping": [0],
                "mc_percent": mc_percent,
                "layer_num": layer_num,
                "total_layer_num": 4,
                "ams": {
                    "tray_now": tray_now,
                    "ams": [
                        {
                            "id": "33",
                            "tray": [slot1, {"id": "1"}, slot3, {"id": "3"}, {"id": "4"}, {"id": "5"}, {"id": "6"}],
                        }
                    ],
                },
            }
        }

    http_client = httpx.Client(base_url="https://example.workers.dev", transport=httpx.MockTransport(handler))
    cloud = CloudClient(CloudConfig(base_url="https://example.workers.dev", api_token="tok"), http_client=http_client)
    worker = PrinterMqttWorker(
        printer=_make_printer(),
        cloud=cloud,
        ftps_loader=lambda ip, code, gfile, port: make_single_color_3mf_with_gcode(),
    )

    # 1. Start printing on Slot 1 (SP-002)
    worker.handle_report_payload(make_blue_report("RUNNING", tray_now="0", slot1_empty=False, mc_percent=10, layer_num=1))
    # 2. Auto-refill at layer 2 (mc_percent=50%, but G-code layer 1-2 is exact 140g!):
    worker.handle_report_payload(make_blue_report("RUNNING", tray_now="0", slot1_empty=True, mc_percent=50, layer_num=2))
    worker.handle_report_payload(make_blue_report("RUNNING", tray_now="2", slot1_empty=True, mc_percent=50, layer_num=2))

    # IMMEDIATELY at handover (before FINISH!), filament-runout is posted with exact 140.0g!
    runouts = [body for path, body in posted if path == "/api/ingest/filament-runout"]
    assert len(runouts) == 1
    assert runouts[0]["tray_uuid"] == uuid_sp002
    assert runouts[0]["reason"] == "auto_refill_exhausted"
    assert runouts[0]["consumed_g_before_runout"] == 140.0

    # 3. Print finishes at layer 4 -> print-job splits 140g (already_deducted=True) + 60g (SP-001)
    worker.handle_report_payload(make_blue_report("FINISH", tray_now="2", slot1_empty=True, mc_percent=100, layer_num=4))

    jobs = [body for path, body in posted if path == "/api/ingest/print-job"]
    assert len(jobs) == 1
    assert len(jobs[0]["usages"]) == 2
    assert jobs[0]["usages"][0]["tray_uuid"] == uuid_sp002
    assert jobs[0]["usages"][0]["used_g"] == 140.0
    assert jobs[0]["usages"][0]["already_deducted"] is True
    assert jobs[0]["usages"][1]["tray_uuid"] == uuid_sp001
    assert jobs[0]["usages"][1]["used_g"] == 60.0
    assert jobs[0]["usages"][1].get("already_deducted") is None
    cloud.close()


def test_worker_failed_multicolor_uses_exact_gcode_layer_and_skips_unprinted_color():
    posted: list[tuple[str, dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        import json

        posted.append((request.url.path, json.loads(request.content.decode("utf-8"))))
        return httpx.Response(200, json={"ok": True})

    def make_multicolor_3mf() -> bytes:
        xml = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="name" value="TwoTone_TopLogo"/>
    <filament id="1" type="PETG-HF" color="#000000" used_m="30.0" used_g="100.0"/>
    <filament id="2" type="PLA Matte" color="#FFFFFF" used_m="10.0" used_g="30.0"/>
  </plate>
</config>"""
        gcode = """M83
M620 S0A
; layer num/total_layer_count: 1/4
G1 X10 Y10 E50.0
; layer num/total_layer_count: 2/4
G1 X20 Y20 E30.0
; layer num/total_layer_count: 3/4
G1 X30 Y30 E20.0
M620 S1A
G1 X40 Y40 E15.0
; layer num/total_layer_count: 4/4
G1 X50 Y50 E15.0
"""
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("Metadata/slice_info.config", xml.encode("utf-8"))
            zf.writestr("Metadata/plate_1.gcode", gcode.encode("utf-8"))
        return buf.getvalue()

    http_client = httpx.Client(base_url="https://example.workers.dev", transport=httpx.MockTransport(handler))
    cloud = CloudClient(CloudConfig(base_url="https://example.workers.dev", api_token="tok"), http_client=http_client)
    worker = PrinterMqttWorker(
        printer=_make_printer(),
        cloud=cloud,
        ftps_loader=lambda ip, code, gfile, port: make_multicolor_3mf(),
    )

    worker.handle_report_payload(
        _make_p3c_report(
            "RUNNING",
            extra_print={
                "subtask_id": "mc-fail-1",
                "gcode_file": "/cache/TwoTone.3mf",
                "ams_mapping": [0, 1],
                "mc_percent": 50,
                "layer_num": 2,
                "total_layer_num": 4,
            },
        )
    )
    worker.handle_report_payload(
        _make_p3c_report(
            "FAILED",
            extra_print={
                "subtask_id": "mc-fail-1",
                "gcode_file": "/cache/TwoTone.3mf",
                "mc_percent": 50,
                "layer_num": 2,
                "total_layer_num": 4,
            },
        )
    )

    jobs = [body for path, body in posted if path == "/api/ingest/print-job"]
    assert len(jobs) == 1
    # Only Black PETG (80.0g) was extruded by layer 2; White PLA (only in layers 3-4) is 0g and omitted!
    assert len(jobs[0]["usages"]) == 1
    assert jobs[0]["usages"][0]["tray_uuid"] == UUID_BLACK
    assert jobs[0]["usages"][0]["used_g"] == 80.0
    cloud.close()


def test_p3c_nozzle_snow_crosscheck_filters_stale_ams3p_cache_and_triggers_nozzle_unbound_runout():
    posted: list[tuple[str, dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        import json

        posted.append((request.url.path, json.loads(request.content.decode("utf-8"))))
        return httpx.Response(200, json={"ok": True})

    def make_single_color_3mf_with_gcode() -> bytes:
        xml = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="name" value="Plate2_Front_Right"/>
    <filament id="1" type="PLA Matte" color="#0078BF" used_m="60.0" used_g="194.48"/>
  </plate>
</config>"""
        gcode = """M83
M620 S0A
; layer num/total_layer_count: 1/4
G1 X10 Y10 E50.0
; layer num/total_layer_count: 2/4
G1 X20 Y20 E50.0
; layer num/total_layer_count: 3/4
G1 X30 Y30 E50.0
; layer num/total_layer_count: 4/4
G1 X40 Y40 E50.0
"""
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("Metadata/slice_info.config", xml.encode("utf-8"))
            zf.writestr("Metadata/plate_1.gcode", gcode.encode("utf-8"))
        return buf.getvalue()

    uuid_sp003 = "33330000333300003333000033330003"
    uuid_sp001 = "338111B03DD0415689D5DACCC42E334A"
    uuid_sp004 = "44440000444400004444000044440004"

    # Real P3C AMS-33 snapshot: Slot 1 (T0=8448), Slot 3 (T2=8450), Slot 5 (T4=8452)
    base_ams = {
        "tray_now": "2",
        "ams": [
            {
                "id": "33",
                "tray": [
                    {
                        "id": "0",
                        "tray_uuid": uuid_sp003,
                        "tray_type": "PLA",
                        "tray_sub_brands": "PLA Matte",
                        "tray_color": "F99963FF",
                        "tray_weight": "1000",
                        "remain": 100,
                    },
                    {"id": "1"},
                    {
                        "id": "2",
                        "tray_uuid": uuid_sp001,
                        "tray_type": "PLA",
                        "tray_sub_brands": "PLA Matte",
                        "tray_color": "0078BFFF",
                        "tray_weight": "1000",
                        "remain": 6,  # Stale 6% cache stays in ams.tray[2] even after runout!
                    },
                    {"id": "3"},
                    {
                        "id": "4",
                        "tray_uuid": uuid_sp004,
                        "tray_type": "PLA",
                        "tray_sub_brands": "PLA Matte",
                        "tray_color": "FFFFFFFF",
                        "tray_weight": "1000",
                        "remain": 99,
                    },
                    {"id": "5"},
                    {"id": "6"},
                ],
            }
        ],
    }

    http_client = httpx.Client(base_url="https://example.workers.dev", transport=httpx.MockTransport(handler))
    cloud = CloudClient(CloudConfig(base_url="https://example.workers.dev", api_token="tok"), http_client=http_client)
    worker = PrinterMqttWorker(
        printer=_make_printer(),
        cloud=cloud,
        ftps_loader=lambda ip, code, gfile, port: make_single_color_3mf_with_gcode(),
    )

    # 1. Printing starts: T0=8448, T2=8450 (SP-001 active), T4=8452 -> all 3 slots occupied
    worker.handle_report_payload(
        {
            "print": {
                "gcode_state": "RUNNING",
                "subtask_id": "p3c-snow-1",
                "subtask_name": "Plate2_Front_Right",
                "gcode_file": "/data/Metadata/plate_1.gcode",
                "ams_mapping": [2],
                "mc_percent": 25,
                "layer_num": 1,
                "total_layer_num": 4,
                "ams": base_ams,
                "device": {
                    "nozzle": {
                        "info": [
                            {"id": 0, "snow": 8448, "rfid": 6, "stat": 160},
                            {"id": 1, "snow": 65023, "rfid": 0, "stat": 0},
                            {"id": 2, "snow": 8450, "rfid": 6, "stat": 160},
                            {"id": 3, "snow": 65023, "rfid": 0, "stat": 0},
                            {"id": 4, "snow": 8452, "rfid": 6, "stat": 161},
                        ]
                    }
                },
            }
        }
    )

    snaps = [body for path, body in posted if path == "/api/ingest/ams-snapshot"]
    assert len(snaps) == 1
    assert snaps[0]["slots"][0]["is_empty"] is False  # Slot 1
    assert snaps[0]["slots"][2]["is_empty"] is False  # Slot 3 (SP-001 bound)
    assert snaps[0]["slots"][4]["is_empty"] is False  # Slot 5

    # 2. Delta packet arrives at layer 2: ONLY device.nozzle.info updates T2 -> snow=65023, rfid=0, stat=0!
    #    ams.tray[2] still has stale cached SP-001 (6%)!
    worker.handle_report_payload(
        {
            "print": {
                "gcode_state": "RUNNING",
                "mc_percent": 50,
                "layer_num": 2,
                "device": {
                    "nozzle": {
                        "info": [
                            {"id": 2, "snow": 65023, "rfid": 0, "stat": 0},
                        ]
                    }
                },
            }
        }
    )

    # AMS snapshot MUST immediately clear Slot 3 (stale cache filtered!) while keeping Slot 1 & Slot 5 occupied!
    snaps = [body for path, body in posted if path == "/api/ingest/ams-snapshot"]
    assert len(snaps) == 2
    assert snaps[1]["slots"][0]["is_empty"] is False
    assert snaps[1]["slots"][2]["is_empty"] is True
    assert snaps[1]["slots"][2]["tray_uuid"] is None
    assert snaps[1]["slots"][4]["is_empty"] is False

    # AND nozzle_unbound_runout MUST immediately settle SP-001 at layer 2 (50% of 194.48g = 97.24g)!
    runouts = [body for path, body in posted if path == "/api/ingest/filament-runout"]
    assert len(runouts) == 1
    assert runouts[0]["tray_uuid"] == uuid_sp001
    assert runouts[0]["reason"] == "nozzle_unbound_runout"
    assert runouts[0]["consumed_g_before_runout"] == 97.24

    # 3. Subsequent full pushall with stale ams.tray[2] (6%) + T2 snow=65023 MUST keep Slot 3 empty (no ghost revival!)
    worker.handle_report_payload(
        {
            "print": {
                "gcode_state": "IDLE",
                "ams": base_ams,
                "device": {
                    "nozzle": {
                        "info": [
                            {"id": 0, "snow": 8448, "rfid": 6, "stat": 160},
                            {"id": 1, "snow": 65023, "rfid": 0, "stat": 0},
                            {"id": 2, "snow": 65023, "rfid": 0, "stat": 0},
                            {"id": 3, "snow": 65023, "rfid": 0, "stat": 0},
                            {"id": 4, "snow": 8452, "rfid": 6, "stat": 161},
                        ]
                    }
                },
            }
        }
    )
    assert worker._latest_slots[2]["is_empty"] is True
    cloud.close()
