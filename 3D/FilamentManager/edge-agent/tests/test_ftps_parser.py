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
    parse_gcode_layer_extrusions,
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


def test_parse_3mf_gcode_per_layer_extrusions_handles_asymmetric_multicolor():
    # Filament 1 (total 100g): prints 80mm in layers 1-2, 20mm in layers 3-4 -> layer 2 = exact 80.0g!
    # Filament 2 (total 40g): prints 0mm in layers 1-2, 50mm in layers 3-4 -> layer 2 = exact 0.0g!
    slice_xml = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="name" value="Asymmetric_MultiColor"/>
    <filament id="1" type="PLA Matte" color="#0078BF" used_m="33.0" used_g="100.00"/>
    <filament id="2" type="PLA Matte" color="#FFFFFF" used_m="13.0" used_g="40.00"/>
  </plate>
</config>
"""
    gcode = """M83
M620 S0A
; CHANGE_LAYER
; layer num/total_layer_count: 1/4
G1 X10 Y10 E50.0
G1 E-0.8
G1 E0.8
; CHANGE_LAYER
; layer num/total_layer_count: 2/4
G1 X20 Y20 E30.0
; CHANGE_LAYER
; layer num/total_layer_count: 3/4
G1 X30 Y30 E20.0
M620 S1A
G1 X40 Y40 E25.0
; CHANGE_LAYER
; layer num/total_layer_count: 4/4
G1 X50 Y50 E25.0
M620 S255
"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("Metadata/slice_info.config", slice_xml.encode("utf-8"))
        zf.writestr("Metadata/plate_1.gcode", gcode.encode("utf-8"))

    res = parse_3mf_bytes(buf.getvalue(), gcode_file="/data/Metadata/plate_1.gcode")
    assert res.has_gcode_layers is True
    assert res.total_layers == 4
    # At layer 2 (50% of layers, but 80% of Filament 1's material and 0% of Filament 2's material!)
    assert res.grams_for_layer_range(1, 0, 2, fallback_start_pct=0, fallback_end_pct=50) == 80.0
    assert res.grams_for_layer_range(1, 2, None, fallback_start_pct=50, fallback_end_pct=100) == 20.0
    assert res.grams_for_layer_range(2, 0, 2, fallback_start_pct=0, fallback_end_pct=50) == 0.0
    assert res.grams_for_layer_range(2, 2, None, fallback_start_pct=50, fallback_end_pct=100) == 40.0


def test_parse_gcode_streaming_equals_string_and_streams_from_3mf():
    sample_gcode = "\n".join(
        [
            "; HEADER_BLOCK",
            "; layer num/total_layer_count: 1/3",
            "M83",
            "M620 S0",
            "G1 X10 Y10 E10.0",
            "; layer num/total_layer_count: 2/3",
            "G1 X20 Y20 E30.0",
            "; layer num/total_layer_count: 3/3",
            "G1 X30 Y30 E60.0",
        ]
    )
    cum_str, layers_str = parse_gcode_layer_extrusions(sample_gcode, default_filament_index=1)
    cum_gen, layers_gen = parse_gcode_layer_extrusions(
        (line + "\n" for line in sample_gcode.splitlines()),
        default_filament_index=1,
    )

    assert layers_str == 3
    assert layers_gen == 3
    assert cum_gen == cum_str == {1: {1: 10.0, 2: 40.0, 3: 100.0}}

    slice_xml = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="name" value="Stream_Plate"/>
    <filament id="1" type="PETG" color="#FFFFFF" used_m="1.00" used_g="50.00"/>
  </plate>
</config>
"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("Metadata/slice_info.config", slice_xml.encode("utf-8"))
        zf.writestr("Metadata/plate_1.gcode", sample_gcode.encode("utf-8"))

    parsed = parse_3mf_bytes(buf.getvalue(), gcode_file="/Stream_Plate.gcode.3mf")
    assert parsed.has_gcode_layers is True
    assert parsed.total_layers == 3
    assert parsed.grams_for_layer_range(1, start_layer_exclusive=0, end_layer_inclusive=2) == 20.0
    assert parsed.grams_for_layer_range(1, start_layer_exclusive=2, end_layer_inclusive=3) == 30.0
