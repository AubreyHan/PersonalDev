from __future__ import annotations

import base64
import io
import zipfile

from PIL import Image, ImageDraw

from ftps_parser import (
    MAX_THUMBNAIL_BYTES,
    build_3mf_candidate_paths,
    compress_thumbnail_to_webp_data_url,
    parse_3mf_bytes,
)


def _make_sample_png(width: int = 800, height: int = 800) -> bytes:
    """生成一张含彩色渐变与几何细节的高分辨率测试 PNG（模拟 Bambu Studio 切片预览图）。"""
    img = Image.new("RGBA", (width, height), (245, 248, 250, 255))
    draw = ImageDraw.Draw(img)
    for i in range(0, min(width, height) // 2, 12):
        draw.rectangle([i, i, width - i, height - i], outline=((i * 7) % 255, (i * 3) % 255, 160, 255), width=4)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_sample_3mf() -> bytes:
    slice_xml = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="name" value="车载底盒_底座"/>
    <filament id="1" type="PETG-HF" color="#000000" used_m="14.23" used_g="42.35"/>
    <filament id="2" type="PLA Matte" color="#FFFFFF" used_m="4.10" used_g="12.08"/>
    <filament id="3" type="PLA" color="#FF0000" used_m="0.00" used_g="0.00"/>
  </plate>
  <plate>
    <metadata key="index" value="2"/>
    <metadata key="name" value="车载底盒_上盖"/>
    <filament id="1" type="PETG-HF" color="#000000" used_m="8.12" used_g="24.67"/>
  </plate>
</config>
"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("Metadata/slice_info.config", slice_xml.encode("utf-8"))
        zf.writestr("Metadata/plate_1.png", _make_sample_png(900, 900))
        zf.writestr("Metadata/plate_2.png", _make_sample_png(640, 640))
    return buf.getvalue()


def test_parse_3mf_plate1_exact_grams_and_compressed_thumbnail():
    raw_3mf = _make_sample_3mf()
    res = parse_3mf_bytes(raw_3mf, gcode_file="/cache/CarHolder_plate_1.3mf")

    assert res.plate_index == 1
    assert res.plate_name == "车载底盒_底座"
    # used_g == 0 的第 3 卷应被忽略
    assert len(res.usages) == 2
    assert res.usages[0].filament_index == 1
    assert res.usages[0].material == "PETG-HF"
    assert res.usages[0].color_hex == "000000FF"
    assert res.usages[0].used_g == 42.35
    assert res.usages[1].filament_index == 2
    assert res.usages[1].used_g == 12.08

    assert res.thumbnail_data_url is not None
    assert res.thumbnail_data_url.startswith("data:image/webp;base64,")
    decoded = base64.b64decode(res.thumbnail_data_url.split(",", 1)[1])
    assert len(decoded) <= MAX_THUMBNAIL_BYTES


def test_parse_3mf_selects_plate2_by_filename():
    raw_3mf = _make_sample_3mf()
    res = parse_3mf_bytes(raw_3mf, gcode_file="/cache/CarHolder_plate_2.gcode.3mf")

    assert res.plate_index == 2
    assert res.plate_name == "车载底盒_上盖"
    assert len(res.usages) == 1
    assert res.usages[0].used_g == 24.67
    assert res.thumbnail_data_url is not None


def test_compress_thumbnail_handles_corrupt_bytes_gracefully():
    assert compress_thumbnail_to_webp_data_url(b"not-a-valid-png") is None


def test_build_3mf_candidate_paths_prioritizes_subtask_name_over_plate_gcode():
    paths = build_3mf_candidate_paths(
        gcode_file="/data/Metadata/plate_1.gcode",
        subtask_name="plate4_base_back_right",
    )
    assert paths[0] == "/cache/plate4_base_back_right.3mf"
    assert "/cache/plate4_base_back_right.gcode.3mf" in paths
    assert "/plate4_base_back_right.3mf" in paths
    assert "/data/Metadata/plate_1.3mf" in paths
