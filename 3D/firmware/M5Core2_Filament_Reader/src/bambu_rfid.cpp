#include "bambu_rfid.h"

#include <ArduinoJson.h>
#include <mbedtls/md.h>
#include <stdio.h>
#include <string.h>

namespace {

// Verified Bambu-Research-Group/RFID-Tag-Guide master salt and info
const uint8_t kBambuMasterSalt[16] = {
    0x9a, 0x75, 0x9c, 0xf2, 0xc4, 0xf7, 0xca, 0xff,
    0x22, 0x2c, 0xb9, 0x76, 0x9b, 0x41, 0xbc, 0x96
};
const uint8_t kBambuInfo[7] = {'R', 'F', 'I', 'D', '-', 'A', '\0'};

uint16_t readU16LE(const uint8_t* p) {
    return static_cast<uint16_t>(p[0]) | (static_cast<uint16_t>(p[1]) << 8);
}

void writeU16LE(uint8_t* p, uint16_t v) {
    p[0] = static_cast<uint8_t>(v & 0xFF);
    p[1] = static_cast<uint8_t>((v >> 8) & 0xFF);
}

float readF32LE(const uint8_t* p) {
    float f = 0.0f;
    memcpy(&f, p, sizeof(float));
    return f;
}

void writeF32LE(uint8_t* p, float f) {
    memcpy(p, &f, sizeof(float));
}

String readAsciiClean(const uint8_t* p, size_t len) {
    String s;
    s.reserve(len);
    for (size_t i = 0; i < len; ++i) {
        char c = static_cast<char>(p[i]);
        if (c == '\0') {
            s += ' ';
        } else if (c >= 0x20 && c <= 0x7E) {
            s += c;
        }
    }
    s.trim();
    return s;
}

String formatBambuDate(const String& raw) {
    if (raw.length() == 0) return "";
    // Expected: YYYY_MM_DD_HH_MM
    int y = 0, mo = 0, d = 0, h = 0, mi = 0;
    if (sscanf(raw.c_str(), "%d_%d_%d_%d_%d", &y, &mo, &d, &h, &mi) == 5) {
        char buf[24];
        snprintf(buf, sizeof(buf), "%04d-%02d-%02d %02d:%02d", y, mo, d, h, mi);
        return String(buf);
    }
    return raw;
}

bool hkdfSha256(const uint8_t* salt,
                size_t saltLen,
                const uint8_t* ikm,
                size_t ikmLen,
                const uint8_t* info,
                size_t infoLen,
                uint8_t* okm,
                size_t okmLen) {
    const mbedtls_md_info_t* md = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
    if (!md) return false;

    // 1. Extract: PRK = HMAC-SHA256(salt, ikm)
    uint8_t prk[32];
    if (mbedtls_md_hmac(md, salt, saltLen, ikm, ikmLen, prk) != 0) {
        return false;
    }

    // 2. Expand: T(i) = HMAC-SHA256(PRK, T(i-1) | info | i)
    uint8_t t[32];
    size_t tLen = 0;
    size_t offset = 0;
    uint8_t counter = 1;

    mbedtls_md_context_t ctx;
    mbedtls_md_init(&ctx);
    if (mbedtls_md_setup(&ctx, md, 1) != 0) {
        mbedtls_md_free(&ctx);
        return false;
    }

    bool ok = true;
    while (offset < okmLen) {
        if (mbedtls_md_hmac_starts(&ctx, prk, sizeof(prk)) != 0 ||
            (tLen > 0 && mbedtls_md_hmac_update(&ctx, t, tLen) != 0) ||
            (infoLen > 0 && mbedtls_md_hmac_update(&ctx, info, infoLen) != 0) ||
            mbedtls_md_hmac_update(&ctx, &counter, 1) != 0 ||
            mbedtls_md_hmac_finish(&ctx, t) != 0) {
            ok = false;
            break;
        }
        tLen = sizeof(t);
        size_t copyLen = (okmLen - offset < tLen) ? (okmLen - offset) : tLen;
        memcpy(okm + offset, t, copyLen);
        offset += copyLen;
        ++counter;
    }

    mbedtls_md_free(&ctx);
    return ok;
}

uint32_t parseHexColor(const String& hexStr) {
    String clean = hexStr;
    clean.trim();
    if (clean.startsWith("#")) clean.remove(0, 1);
    if (clean.length() == 6) clean += "FF";
    if (clean.length() != 8) return 0xFFFFFFFF;
    uint32_t v = strtoul(clean.c_str(), nullptr, 16);
    return v;
}

bool tryParseOpenSpoolJson(const String& jsonText, FilamentInfo& out) {
    int start = jsonText.indexOf('{');
    int end = jsonText.lastIndexOf('}');
    if (start < 0 || end <= start) return false;

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, jsonText.substring(start, end + 1));
    if (err || !doc.is<JsonObject>()) return false;

    bool hasOpenSpoolKeys = doc["type"].is<const char*>() ||
                            doc["brand"].is<const char*>() ||
                            doc["color_hex"].is<const char*>() ||
                            doc["protocol"].is<const char*>();
    if (!hasOpenSpoolKeys) return false;

    out.valid = true;
    out.coreBlocksComplete = blockValid[1] && blockValid[2] && blockValid[4] && blockValid[5] && blockValid[9];
    out.sourceType = "OpenSpool NFC";
    String brand = doc["brand"] | "";
    String type = doc["type"] | "";
    String subtype = doc["subtype"] | "";

    out.filamentType = type.length() ? type : "NFC";
    if (brand.length() && type.length()) {
        out.detailedType = brand + " " + type + (subtype.length() ? (" " + subtype) : "");
    } else if (type.length()) {
        out.detailedType = type;
    } else {
        out.detailedType = "OpenSpool";
    }

    if (doc["color_hex"].is<const char*>()) {
        out.colorRGBA1 = parseHexColor(doc["color_hex"].as<const char*>());
        out.colorCount = 1;
    }
    if (doc["min_temp"].is<int>()) out.minHotendC = doc["min_temp"].as<uint16_t>();
    if (doc["max_temp"].is<int>()) out.maxHotendC = doc["max_temp"].as<uint16_t>();
    if (doc["bed_temp"].is<int>()) out.bedTempC = doc["bed_temp"].as<uint16_t>();
    if (doc["weight"].is<int>()) out.spoolWeightG = doc["weight"].as<uint16_t>();
    if (doc["diameter"].is<float>()) out.filamentDiameterMm = doc["diameter"].as<float>();
    out.extraNote = jsonText.substring(start, end + 1);
    return true;
}

String decodeUriPrefix(uint8_t code) {
    switch (code) {
        case 0x01: return "http://www.";
        case 0x02: return "https://www.";
        case 0x03: return "http://";
        case 0x04: return "https://";
        case 0x05: return "tel:";
        case 0x06: return "mailto:";
        default: return "";
    }
}

}  // namespace

String bytesToHexStr(const uint8_t* data, size_t len) {
    String s;
    s.reserve(len * 2);
    static const char kHex[] = "0123456789ABCDEF";
    for (size_t i = 0; i < len; ++i) {
        s += kHex[(data[i] >> 4) & 0x0F];
        s += kHex[data[i] & 0x0F];
    }
    return s;
}

String formatRgbHex(uint32_t rgba) {
    char buf[10];
    snprintf(buf, sizeof(buf), "#%02X%02X%02X",
             static_cast<unsigned>((rgba >> 24) & 0xFF),
             static_cast<unsigned>((rgba >> 16) & 0xFF),
             static_cast<unsigned>((rgba >> 8) & 0xFF));
    return String(buf);
}

String formatRgbaHex(uint32_t rgba) {
    char buf[10];
    snprintf(buf, sizeof(buf), "%02X%02X%02X%02X",
             static_cast<unsigned>((rgba >> 24) & 0xFF),
             static_cast<unsigned>((rgba >> 16) & 0xFF),
             static_cast<unsigned>((rgba >> 8) & 0xFF),
             static_cast<unsigned>(rgba & 0xFF));
    return String(buf);
}

bool bambuDeriveKeys(const uint8_t uid4[4], uint8_t keyA[16][6]) {
    uint8_t okm[16 * 6];
    if (!hkdfSha256(kBambuMasterSalt, sizeof(kBambuMasterSalt),
                    uid4, 4,
                    kBambuInfo, sizeof(kBambuInfo),
                    okm, sizeof(okm))) {
        return false;
    }
    for (int s = 0; s < 16; ++s) {
        memcpy(keyA[s], okm + s * 6, 6);
    }
    return true;
}

bool bambuSelfTest() {
    const uint8_t testUid[4] = {0xA1, 0xB2, 0xC3, 0xD4};
    const uint8_t expected[5][6] = {
        {0x03, 0xA4, 0xF0, 0xB4, 0xF9, 0xC7},
        {0x05, 0x6E, 0x45, 0x49, 0x53, 0x85},
        {0x3F, 0xF6, 0x0B, 0x7B, 0x51, 0x02},
        {0xEF, 0x2E, 0xDC, 0x12, 0x84, 0x8F},
        {0x27, 0x5A, 0xFE, 0x4B, 0xE3, 0xF6},
    };

    uint8_t keys[16][6];
    if (!bambuDeriveKeys(testUid, keys)) {
        Serial.println("[SELFTEST] HKDF compute failed");
        return false;
    }

    bool pass = true;
    for (int s = 0; s < 5; ++s) {
        String got = bytesToHexStr(keys[s], 6);
        String exp = bytesToHexStr(expected[s], 6);
        bool match = (memcmp(keys[s], expected[s], 6) == 0);
        Serial.printf("[SELFTEST] Sector %d: %s (expected %s) %s\n",
                      s, got.c_str(), exp.c_str(), match ? "OK" : "MISMATCH");
        if (!match) pass = false;
    }
    Serial.printf("[SELFTEST] Bambu HKDF-SHA256 %s\n", pass ? "PASS" : "FAIL");
    return pass;
}

bool parseBambuBlocks(const uint8_t uid4[4],
                      const uint8_t blocks[17][16],
                      const bool blockValid[17],
                      FilamentInfo& out) {
    out = FilamentInfo{};
    out.uidHex = bytesToHexStr(uid4, 4);
    out.sourceType = "Bambu RFID";

    if (!blockValid[2] && !blockValid[4] && !blockValid[5]) {
        return false;
    }

    out.valid = true;
    out.coreBlocksComplete = blockValid[1] && blockValid[2] && blockValid[4] && blockValid[5] && blockValid[9];

    if (blockValid[1]) {
        out.variantId = readAsciiClean(blocks[1], 8);
        out.materialId = readAsciiClean(blocks[1] + 8, 8);
    }
    if (blockValid[2]) {
        out.filamentType = readAsciiClean(blocks[2], 16);
    }
    if (blockValid[4]) {
        out.detailedType = readAsciiClean(blocks[4], 16);
    }
    if (out.detailedType.isEmpty()) {
        out.detailedType = out.filamentType;
    }

    if (blockValid[5]) {
        const uint8_t* b5 = blocks[5];
        out.colorRGBA1 = (static_cast<uint32_t>(b5[0]) << 24) |
                         (static_cast<uint32_t>(b5[1]) << 16) |
                         (static_cast<uint32_t>(b5[2]) << 8) |
                         static_cast<uint32_t>(b5[3]);
        out.spoolWeightG = readU16LE(b5 + 4);
        out.filamentDiameterMm = readF32LE(b5 + 8);
    }

    if (blockValid[6]) {
        const uint8_t* b6 = blocks[6];
        out.dryingTempC = readU16LE(b6 + 0);
        out.dryingTimeH = readU16LE(b6 + 2);
        out.bedTempType = readU16LE(b6 + 4);
        out.bedTempC = readU16LE(b6 + 6);
        out.maxHotendC = readU16LE(b6 + 8);   // Block 6 [8..9] is MAX
        out.minHotendC = readU16LE(b6 + 10);  // Block 6 [10..11] is MIN
    }

    if (blockValid[8]) {
        out.nozzleDiameterMm = readF32LE(blocks[8] + 12);
    }
    if (blockValid[9]) {
        out.trayUuid = bytesToHexStr(blocks[9], 16);
    }
    if (blockValid[10]) {
        out.spoolWidthMm = readU16LE(blocks[10] + 4) / 100.0f;
    }
    if (blockValid[12]) {
        out.productionDate = formatBambuDate(readAsciiClean(blocks[12], 16));
    }
    if (blockValid[14]) {
        out.filamentLengthM = readU16LE(blocks[14] + 4);
    }

    out.colorCount = 1;
    if (blockValid[16]) {
        const uint8_t* b16 = blocks[16];
        if (b16[0] == 0x02 && b16[1] == 0x00) {
            uint16_t cnt = readU16LE(b16 + 2);
            if (cnt == 2) {
                out.colorCount = 2;
                // Second color bytes are b16[4..7] reversed
                out.colorRGBA2 = (static_cast<uint32_t>(b16[7]) << 24) |
                                 (static_cast<uint32_t>(b16[6]) << 16) |
                                 (static_cast<uint32_t>(b16[5]) << 8) |
                                 static_cast<uint32_t>(b16[4]);
            }
        }
    }

    return true;
}

bool parseNtagNdef(const uint8_t* uid,
                   uint8_t uidLen,
                   const uint8_t* mem,
                   size_t memLen,
                   FilamentInfo& out) {
    out = FilamentInfo{};
    out.valid = true;
    out.coreBlocksComplete = blockValid[1] && blockValid[2] && blockValid[4] && blockValid[5] && blockValid[9];
    out.uidHex = bytesToHexStr(uid, uidLen);
    out.sourceType = "NDEF Tag";
    out.filamentType = "NTAG";
    out.detailedType = "NTAG21x 标签";
    out.colorRGBA1 = 0x3A86FFFF;

    // Scan Type 2 TLV blocks
    size_t pos = 0;
    const uint8_t* ndefMsg = nullptr;
    size_t ndefLen = 0;

    while (pos < memLen) {
        uint8_t tag = mem[pos++];
        if (tag == 0x00) continue;       // NULL TLV
        if (tag == 0xFE) break;          // Terminator TLV
        if (pos >= memLen) break;

        size_t tlvLen = mem[pos++];
        if (tlvLen == 0xFF) {
            if (pos + 2 > memLen) break;
            tlvLen = (static_cast<size_t>(mem[pos]) << 8) | mem[pos + 1];
            pos += 2;
        }
        if (pos + tlvLen > memLen) {
            tlvLen = memLen - pos;
        }
        if (tag == 0x03 && tlvLen > 0) {
            ndefMsg = mem + pos;
            ndefLen = tlvLen;
            break;
        }
        pos += tlvLen;
    }

    if (!ndefMsg || ndefLen < 3) {
        out.extraNote = "未检测到 NDEF 数据";
        return true;
    }

    // Parse NDEF records
    size_t rpos = 0;
    String combinedText;
    while (rpos < ndefLen) {
        uint8_t hdr = ndefMsg[rpos++];
        bool me = (hdr & 0x40) != 0;
        bool sr = (hdr & 0x10) != 0;
        bool il = (hdr & 0x08) != 0;
        uint8_t tnf = hdr & 0x07;

        if (rpos >= ndefLen) break;
        uint8_t typeLen = ndefMsg[rpos++];

        uint32_t payloadLen = 0;
        if (sr) {
            if (rpos >= ndefLen) break;
            payloadLen = ndefMsg[rpos++];
        } else {
            if (rpos + 4 > ndefLen) break;
            payloadLen = (static_cast<uint32_t>(ndefMsg[rpos]) << 24) |
                         (static_cast<uint32_t>(ndefMsg[rpos + 1]) << 16) |
                         (static_cast<uint32_t>(ndefMsg[rpos + 2]) << 8) |
                         ndefMsg[rpos + 3];
            rpos += 4;
        }

        uint8_t idLen = 0;
        if (il) {
            if (rpos >= ndefLen) break;
            idLen = ndefMsg[rpos++];
        }

        if (rpos + typeLen + idLen > ndefLen) break;
        String recType = readAsciiClean(ndefMsg + rpos, typeLen);
        rpos += typeLen + idLen;

        if (rpos + payloadLen > ndefLen) payloadLen = ndefLen - rpos;
        const uint8_t* payload = ndefMsg + rpos;
        rpos += payloadLen;

        if (tnf == 0x01 && recType == "T" && payloadLen >= 1) {
            uint8_t status = payload[0];
            uint8_t langLen = status & 0x3F;
            if (1 + langLen <= payloadLen) {
                String txt = readAsciiClean(payload + 1 + langLen, payloadLen - 1 - langLen);
                if (tryParseOpenSpoolJson(txt, out)) {
                    out.uidHex = bytesToHexStr(uid, uidLen);
                    return true;
                }
                if (combinedText.length()) combinedText += " | ";
                combinedText += txt;
            }
        } else if (tnf == 0x01 && recType == "U" && payloadLen >= 1) {
            String uri = decodeUriPrefix(payload[0]) + readAsciiClean(payload + 1, payloadLen - 1);
            if (combinedText.length()) combinedText += " | ";
            combinedText += uri;
        } else if ((tnf == 0x02 || tnf == 0x04) && payloadLen > 0) {
            String txt = readAsciiClean(payload, payloadLen);
            if (tryParseOpenSpoolJson(txt, out)) {
                out.uidHex = bytesToHexStr(uid, uidLen);
                return true;
            }
            if (combinedText.length()) combinedText += " | ";
            combinedText += txt;
        }

        if (me) break;
    }

    out.extraNote = combinedText.length() ? combinedText : "NDEF 记录已读取";
    return true;
}

bool buildDemoFilament(uint8_t idx, FilamentInfo& out) {
    uint8_t blocks[17][16] = {};
    bool valid[17] = {};
    uint8_t uid[4] = {0xA1, 0xB2, 0xC3, 0xD4};

    auto setStr = [&](int blk, int off, int len, const char* s) {
        size_t sl = strlen(s);
        for (int i = 0; i < len; ++i) {
            blocks[blk][off + i] = (i < static_cast<int>(sl)) ? static_cast<uint8_t>(s[i]) : 0x00;
        }
    };

    for (int b : {0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 14, 16}) {
        valid[b] = true;
    }

    uint8_t sel = idx % 3;
    for (int i = 0; i < 16; ++i) {
        blocks[9][i] = static_cast<uint8_t>(0xD0 + sel * 0x10 + i);
    }
    if (sel == 0) {
        // Bambu PLA Basic Green
        uid[3] = 0xD4;
        setStr(1, 0, 8, "A00-G1");
        setStr(1, 8, 8, "GFA00");
        setStr(2, 0, 16, "PLA");
        setStr(4, 0, 16, "PLA Basic");
        blocks[5][0] = 0x00; blocks[5][1] = 0xAE; blocks[5][2] = 0x42; blocks[5][3] = 0xFF;
        writeU16LE(blocks[5] + 4, 1000);
        writeF32LE(blocks[5] + 8, 1.75f);
        writeU16LE(blocks[6] + 0, 55);
        writeU16LE(blocks[6] + 2, 8);
        writeU16LE(blocks[6] + 4, 1);
        writeU16LE(blocks[6] + 6, 55);
        writeU16LE(blocks[6] + 8, 230);
        writeU16LE(blocks[6] + 10, 190);
        writeF32LE(blocks[8] + 12, 0.4f);
        writeU16LE(blocks[10] + 4, 6700);
        setStr(12, 0, 16, "2025_03_10_14_25");
        writeU16LE(blocks[14] + 4, 330);
    } else if (sel == 1) {
        // Bambu PETG HF Red
        uid[0] = 0x4B; uid[1] = 0x77; uid[2] = 0x19; uid[3] = 0x8E;
        setStr(1, 0, 8, "G02-R0");
        setStr(1, 8, 8, "GFG02");
        setStr(2, 0, 16, "PETG");
        setStr(4, 0, 16, "PETG HF");
        blocks[5][0] = 0xD6; blocks[5][1] = 0x28; blocks[5][2] = 0x28; blocks[5][3] = 0xFF;
        writeU16LE(blocks[5] + 4, 1000);
        writeF32LE(blocks[5] + 8, 1.75f);
        writeU16LE(blocks[6] + 0, 65);
        writeU16LE(blocks[6] + 2, 8);
        writeU16LE(blocks[6] + 4, 1);
        writeU16LE(blocks[6] + 6, 70);
        writeU16LE(blocks[6] + 8, 260);
        writeU16LE(blocks[6] + 10, 230);
        writeF32LE(blocks[8] + 12, 0.4f);
        writeU16LE(blocks[10] + 4, 6700);
        setStr(12, 0, 16, "2025_04_18_09_40");
        writeU16LE(blocks[14] + 4, 325);
    } else {
        // Bambu PLA Silk Dual Color Blue/Gold
        uid[0] = 0x9C; uid[1] = 0x22; uid[2] = 0x5A; uid[3] = 0x11;
        setStr(1, 0, 8, "A05-D2");
        setStr(1, 8, 8, "GFA05");
        setStr(2, 0, 16, "PLA");
        setStr(4, 0, 16, "PLA Silk Dual");
        blocks[5][0] = 0x1E; blocks[5][1] = 0x5A; blocks[5][2] = 0xA8; blocks[5][3] = 0xFF;
        writeU16LE(blocks[5] + 4, 1000);
        writeF32LE(blocks[5] + 8, 1.75f);
        writeU16LE(blocks[6] + 0, 55);
        writeU16LE(blocks[6] + 2, 8);
        writeU16LE(blocks[6] + 4, 1);
        writeU16LE(blocks[6] + 6, 55);
        writeU16LE(blocks[6] + 8, 230);
        writeU16LE(blocks[6] + 10, 210);
        writeF32LE(blocks[8] + 12, 0.4f);
        writeU16LE(blocks[10] + 4, 6700);
        setStr(12, 0, 16, "2025_05_02_16_10");
        writeU16LE(blocks[14] + 4, 320);
        // Dual color descriptor in Block 16 (b16[4..7] reversed ABGR -> R=b16[7],G=b16[6],B=b16[5],A=b16[4])
        blocks[16][0] = 0x02;
        blocks[16][1] = 0x00;
        writeU16LE(blocks[16] + 2, 2);
        blocks[16][4] = 0xFF;
        blocks[16][5] = 0x3C;
        blocks[16][6] = 0xB4;
        blocks[16][7] = 0xE0;
    }

    memcpy(blocks[0], uid, 4);
    if (!parseBambuBlocks(uid, blocks, valid, out)) return false;
    out.sourceType = "Demo Bambu";
    return true;
}

String filamentToJson(const FilamentInfo& info) {
    JsonDocument doc;
    doc["valid"] = info.valid;
    doc["source"] = info.sourceType;
    doc["uid"] = info.uidHex;
    doc["tray_uuid"] = info.trayUuid;
    doc["type"] = info.filamentType;
    doc["detail"] = info.detailedType;
    doc["material_id"] = info.materialId;
    doc["variant_id"] = info.variantId;
    doc["color_name"] = info.colorName;
    doc["color_count"] = info.colorCount;
    doc["color1"] = formatRgbHex(info.colorRGBA1);
    doc["color_hex"] = formatRgbaHex(info.colorRGBA1);
    if (info.colorCount >= 2) {
        doc["color2"] = formatRgbHex(info.colorRGBA2);
        doc["color_hex2"] = formatRgbaHex(info.colorRGBA2);
    }
    doc["weight_g"] = info.spoolWeightG;
    doc["length_m"] = info.filamentLengthM;
    doc["diameter_mm"] = serialized(String(info.filamentDiameterMm, 2));
    doc["hotend_min_c"] = info.minHotendC;
    doc["hotend_max_c"] = info.maxHotendC;
    doc["bed_c"] = info.bedTempC;
    doc["dry_temp_c"] = info.dryingTempC;
    doc["dry_time_h"] = info.dryingTimeH;
    doc["nozzle_mm"] = serialized(String(info.nozzleDiameterMm, 1));
    doc["spool_width_mm"] = serialized(String(info.spoolWidthMm, 1));
    doc["prod_date"] = info.productionDate;
    if (info.extraNote.length()) {
        doc["note"] = info.extraNote;
    }
    String out;
    serializeJson(doc, out);
    return out;
}
