#include "local_store.h"
#include "bambu_catalog_fallback.h"

#include <ArduinoJson.h>
#include <LittleFS.h>
#include <string.h>

namespace {

constexpr const char* kCatalogPath = "/bambu_catalog.tsv";
constexpr const char* kCatalogTmpPath = "/bambu_catalog.tsv.tmp";
constexpr const char* kCatalogVerPath = "/bambu_catalog.ver";

constexpr const char* kUuidCachePath = "/uuid_cache.tsv";
constexpr const char* kUuidCacheTmpPath = "/uuid_cache.tsv.tmp";

constexpr const char* kPendingPath = "/pending_queue.jsonl";
constexpr const char* kPendingTmpPath = "/pending_queue.jsonl.tmp";

String extractVariantSuffix(const String& variantId) {
    String v = variantId;
    v.trim();
    v.toUpperCase();
    int dash = v.indexOf('-');
    if (dash < 0) return "";
    String s = v.substring(dash + 1);
    s.trim();
    return s;
}

bool parseCatalogLine(const char* line, size_t lineLen, CatalogEntry& out) {
    if (lineLen == 0) return false;
    int col = 0;
    size_t start = 0;
    String cols[6];
    for (size_t i = 0; i <= lineLen; ++i) {
        if (i == lineLen || line[i] == '\t') {
            if (col < 6) {
                size_t segLen = i - start;
                if (segLen > 0) {
                    cols[col].concat(line + start, segLen);
                }
                cols[col].trim();
            }
            ++col;
            start = i + 1;
        }
    }
    if (col < 6) return false;

    cols[0].toUpperCase();  // fila_id
    cols[1].toUpperCase();  // color_code
    cols[4].toUpperCase();  // color_hex
    if (cols[0].isEmpty() || cols[3].isEmpty() || cols[4].isEmpty()) {
        return false;
    }

    out.filaId = cols[0];
    out.colorCode = cols[1];
    out.material = cols[2];
    out.filaType = cols[3];
    out.colorHex = cols[4];
    out.zhName = cols[5];
    return true;
}

}  // namespace

bool LocalStore::lock(uint32_t timeoutMs) {
    if (!mutex_) return true;
    return xSemaphoreTake(mutex_, pdMS_TO_TICKS(timeoutMs)) == pdTRUE;
}

void LocalStore::unlock() {
    if (mutex_) {
        xSemaphoreGive(mutex_);
    }
}

bool LocalStore::begin() {
    if (!mutex_) {
        mutex_ = xSemaphoreCreateMutex();
    }
    if (!lock()) return false;

    mounted_ = LittleFS.begin(true);
    if (!mounted_) {
        Serial.println("[STORE] LittleFS mount failed, using PROGMEM fallback");
    }

    catalog_.clear();
    catalogVersion_ = "";

    bool loadedFromFs = false;
    if (mounted_ && LittleFS.exists(kCatalogPath)) {
        File f = LittleFS.open(kCatalogPath, "r");
        if (f) {
            String tsv = f.readString();
            f.close();
            if (parseCatalogTsvLocked(tsv.c_str(), tsv.length(), false) >= 10) {
                loadedFromFs = true;
                if (LittleFS.exists(kCatalogVerPath)) {
                    File vf = LittleFS.open(kCatalogVerPath, "r");
                    if (vf) {
                        catalogVersion_ = vf.readString();
                        catalogVersion_.trim();
                        catalogVersion_.toLowerCase();
                        vf.close();
                    }
                }
            }
        }
    }

    if (!loadedFromFs) {
        catalog_.clear();
        catalogVersion_ = "";
        parseCatalogTsvLocked(kDefaultBambuCatalogTsv, strlen_P(kDefaultBambuCatalogTsv), true);
    }

    uuidCache_.clear();
    if (mounted_ && LittleFS.exists(kUuidCachePath)) {
        File uf = LittleFS.open(kUuidCachePath, "r");
        if (uf) {
            String content = uf.readString();
            uf.close();
            parseUuidTsvLocked(content);
        }
    }

    pending_.clear();
    if (mounted_) {
        loadPendingQueueLocked();
        for (const auto& p : pending_) {
            String dummy;
            bool exists = false;
            for (const auto& u : uuidCache_) {
                if (u.trayUuid == p.trayUuid) {
                    exists = true;
                    break;
                }
            }
            if (!exists) {
                uuidCache_.push_back(UuidEntry{p.trayUuid, "待同步"});
            }
        }
    }

    Serial.printf("[STORE] Ready: catalog=%u (ver=%s, %s) | uuids=%u | pending=%u\n",
                  static_cast<unsigned>(catalog_.size()),
                  catalogVersion_.length() ? catalogVersion_.c_str() : "builtin",
                  loadedFromFs ? "LittleFS" : "PROGMEM",
                  static_cast<unsigned>(uuidCache_.size()),
                  static_cast<unsigned>(pending_.size()));

    unlock();
    return mounted_;
}

void LocalStore::end() {
    if (!lock(2000)) return;
    if (mounted_) {
        LittleFS.end();
        mounted_ = false;
    }
    unlock();
}

String LocalStore::catalogVersion() {
    String v;
    if (lock()) {
        v = catalogVersion_;
        unlock();
    }
    return v;
}

size_t LocalStore::catalogCount() {
    size_t n = 0;
    if (lock()) {
        n = catalog_.size();
        unlock();
    }
    return n;
}

size_t LocalStore::uuidCacheCount() {
    size_t n = 0;
    if (lock()) {
        n = uuidCache_.size();
        unlock();
    }
    return n;
}

size_t LocalStore::pendingCount() {
    size_t n = 0;
    if (lock()) {
        n = pending_.size();
        unlock();
    }
    return n;
}

bool LocalStore::atomicWriteFile(const char* finalPath, const char* tmpPath, const String& content) {
    if (!mounted_) return false;
    if (LittleFS.exists(tmpPath)) {
        LittleFS.remove(tmpPath);
    }
    File f = LittleFS.open(tmpPath, "w");
    if (!f) {
        return false;
    }
    const size_t total = content.length();
    size_t written = 0;
    if (total > 0) {
        written = f.write(reinterpret_cast<const uint8_t*>(content.c_str()), total);
    }
    f.close();
    if (written != total) {
        LittleFS.remove(tmpPath);
        return false;
    }
    if (LittleFS.exists(finalPath)) {
        LittleFS.remove(finalPath);
    }
    return LittleFS.rename(tmpPath, finalPath);
}

size_t LocalStore::parseCatalogTsvLocked(const char* data, size_t len, bool isProgmem) {
    catalog_.clear();
    if (!data || len == 0) return 0;

    // Rough reserve based on ~40 bytes/line to avoid heap churn
    size_t est = len / 40 + 8;
    catalog_.reserve(est);

    char lineBuf[192];
    size_t linePos = 0;
    for (size_t i = 0; i <= len; ++i) {
        char c = (i < len) ? (isProgmem ? static_cast<char>(pgm_read_byte(data + i)) : data[i]) : '\n';
        if (c == '\r') continue;
        if (c == '\n') {
            if (linePos > 0) {
                CatalogEntry e;
                if (parseCatalogLine(lineBuf, linePos, e)) {
                    catalog_.push_back(std::move(e));
                }
                linePos = 0;
            }
        } else if (linePos < sizeof(lineBuf) - 1) {
            lineBuf[linePos++] = c;
        }
    }
    return catalog_.size();
}

void LocalStore::parseUuidTsvLocked(const String& content) {
    uuidCache_.clear();
    int start = 0;
    const int n = content.length();
    while (start < n) {
        int nl = content.indexOf('\n', start);
        if (nl < 0) nl = n;
        String line = content.substring(start, nl);
        line.trim();
        start = nl + 1;
        if (line.isEmpty()) continue;

        int tab = line.indexOf('\t');
        String uuid = (tab >= 0) ? line.substring(0, tab) : line;
        String code = (tab >= 0) ? line.substring(tab + 1) : "";
        uuid.trim();
        uuid.toUpperCase();
        code.trim();
        if (uuid.length() >= 8) {
            uuidCache_.push_back(UuidEntry{uuid, code});
        }
    }
}

void LocalStore::loadPendingQueueLocked() {
    pending_.clear();
    if (!LittleFS.exists(kPendingPath)) return;
    File f = LittleFS.open(kPendingPath, "r");
    if (!f) return;

    while (f.available()) {
        String line = f.readStringUntil('\n');
        line.trim();
        if (line.isEmpty()) continue;

        JsonDocument doc;
        if (deserializeJson(doc, line)) continue;
        String uuid = doc["tray_uuid"] | "";
        uuid.trim();
        uuid.toUpperCase();
        if (uuid.isEmpty()) continue;

        bool overwrite = doc["overwrite"] | false;
        pending_.push_back(PendingItem{uuid, overwrite, line});
    }
    f.close();
}

bool LocalStore::saveUuidCacheLocked() {
    String out;
    out.reserve(uuidCache_.size() * 44);
    for (const auto& u : uuidCache_) {
        out += u.trayUuid;
        out += '\t';
        out += u.spoolCode;
        out += '\n';
    }
    return atomicWriteFile(kUuidCachePath, kUuidCacheTmpPath, out);
}

bool LocalStore::savePendingQueueLocked() {
    String out;
    for (const auto& p : pending_) {
        out += p.payloadJson;
        out += '\n';
    }
    return atomicWriteFile(kPendingPath, kPendingTmpPath, out);
}

void LocalStore::upsertUuidCacheLocked(const String& upperUuid, const String& spoolCode) {
    for (auto& u : uuidCache_) {
        if (u.trayUuid == upperUuid) {
            if (spoolCode.length()) {
                u.spoolCode = spoolCode;
            }
            return;
        }
    }
    uuidCache_.push_back(UuidEntry{upperUuid, spoolCode.length() ? spoolCode : String("待同步")});
}

void LocalStore::enrichFromCatalog(FilamentInfo& info) {
    if (!lock()) return;

    String filaId = info.materialId;
    filaId.trim();
    filaId.toUpperCase();

    String varSuffix = extractVariantSuffix(info.variantId);
    String hex8 = formatRgbaHex(info.colorRGBA1);
    String hex6 = (hex8.length() >= 6) ? hex8.substring(0, 6) : "";

    // Backfill material / sub_brand if tag missed those blocks
    if (filaId.length() && (info.filamentType.isEmpty() || info.detailedType.isEmpty())) {
        for (const auto& e : catalog_) {
            if (e.filaId == filaId) {
                if (info.filamentType.isEmpty() && e.material.length()) {
                    info.filamentType = e.material;
                }
                if (info.detailedType.isEmpty() && e.filaType.length()) {
                    info.detailedType = e.filaType;
                }
                break;
            }
        }
    }

    String sub = info.detailedType;
    sub.trim();
    sub.toLowerCase();

    String mat = info.filamentType;
    mat.trim();
    mat.toLowerCase();

    String matchedName;

    // Priority 1: filaId + variantSuffix
    if (filaId.length() && varSuffix.length()) {
        for (const auto& e : catalog_) {
            if (e.filaId == filaId && e.colorCode == varSuffix && e.zhName.length()) {
                matchedName = e.zhName;
                break;
            }
        }
    }

    // Priority 2: filaId + hex8
    if (matchedName.isEmpty() && filaId.length() && hex8.length() == 8) {
        for (const auto& e : catalog_) {
            if (e.filaId == filaId && e.colorHex == hex8 && e.zhName.length()) {
                matchedName = e.zhName;
                break;
            }
        }
    }

    // Priority 3: filaId + hex6
    if (matchedName.isEmpty() && filaId.length() && hex6.length() == 6) {
        for (const auto& e : catalog_) {
            if (e.filaId == filaId && e.colorHex.startsWith(hex6) && e.zhName.length()) {
                matchedName = e.zhName;
                break;
            }
        }
    }

    // Priority 4: subBrand + hex8 / hex6
    if (matchedName.isEmpty() && sub.length() && hex8.length() == 8) {
        for (const auto& e : catalog_) {
            String ftype = e.filaType;
            ftype.toLowerCase();
            if (ftype == sub && e.colorHex == hex8 && e.zhName.length()) {
                matchedName = e.zhName;
                break;
            }
        }
        if (matchedName.isEmpty()) {
            for (const auto& e : catalog_) {
                String ftype = e.filaType;
                ftype.toLowerCase();
                if (ftype == sub && e.colorHex.startsWith(hex6) && e.zhName.length()) {
                    matchedName = e.zhName;
                    break;
                }
            }
        }
    }

    // Priority 5: material prefix + hex8 / hex6
    if (matchedName.isEmpty() && mat.length() && hex8.length() == 8) {
        for (const auto& e : catalog_) {
            String ftype = e.filaType;
            ftype.toLowerCase();
            if (ftype.startsWith(mat) && e.colorHex == hex8 && e.zhName.length()) {
                matchedName = e.zhName;
                break;
            }
        }
        if (matchedName.isEmpty()) {
            for (const auto& e : catalog_) {
                String ftype = e.filaType;
                ftype.toLowerCase();
                if (ftype.startsWith(mat) && e.colorHex.startsWith(hex6) && e.zhName.length()) {
                    matchedName = e.zhName;
                    break;
                }
            }
        }
    }

    // Priority 6: Global hex8 / hex6 (skip CCCCCC placeholder)
    if (matchedName.isEmpty() && hex6.length() == 6 && hex6 != "CCCCCC") {
        for (const auto& e : catalog_) {
            if (e.colorHex == hex8 && e.zhName.length()) {
                matchedName = e.zhName;
                break;
            }
        }
        if (matchedName.isEmpty()) {
            for (const auto& e : catalog_) {
                if (e.colorHex.startsWith(hex6) && e.zhName.length()) {
                    matchedName = e.zhName;
                    break;
                }
            }
        }
    }

    info.colorName = matchedName;
    unlock();
}

bool LocalStore::findExistingUuid(const String& trayUuid, String& outSpoolCode) {
    outSpoolCode = "";
    String upper = trayUuid;
    upper.trim();
    upper.toUpperCase();
    if (upper.isEmpty()) return false;

    bool found = false;
    if (lock()) {
        for (const auto& u : uuidCache_) {
            if (u.trayUuid == upper) {
                outSpoolCode = u.spoolCode.length() ? u.spoolCode : String("云端已存在");
                found = true;
                break;
            }
        }
        if (!found) {
            for (const auto& p : pending_) {
                if (p.trayUuid == upper) {
                    outSpoolCode = "待上传队列";
                    found = true;
                    break;
                }
            }
        }
        unlock();
    }
    return found;
}

bool LocalStore::enqueueSave(const FilamentInfo& info, bool overwrite) {
    String uuid = info.trayUuid;
    uuid.trim();
    uuid.toUpperCase();
    if (uuid.isEmpty()) return false;

    JsonDocument doc;
    doc["mode"] = "register";
    if (overwrite) {
        doc["overwrite"] = true;
    }
    doc["tray_uuid"] = uuid;
    if (info.uidHex.length()) doc["tag_uid"] = info.uidHex;
    doc["brand"] = "Bambu Lab";
    doc["material"] = info.filamentType.length() ? info.filamentType : "PLA";
    if (info.detailedType.length()) doc["sub_brand"] = info.detailedType;
    if (info.materialId.length()) doc["tray_info_idx"] = info.materialId;
    if (info.variantId.length()) doc["variant_id"] = info.variantId;
    if (info.colorName.length()) doc["color_name"] = info.colorName;
    doc["color_hex"] = formatRgbaHex(info.colorRGBA1);
    if (info.filamentDiameterMm > 0.1f) {
        doc["diameter_mm"] = serialized(String(info.filamentDiameterMm, 2));
    }
    if (info.spoolWeightG > 0) {
        doc["tray_weight_g"] = info.spoolWeightG;
    }
    doc["spool_type"] = "spooled";
    if (info.minHotendC > 0) doc["nozzle_temp_min"] = info.minHotendC;
    if (info.maxHotendC > 0) doc["nozzle_temp_max"] = info.maxHotendC;
    if (info.bedTempC > 0) doc["bed_temp"] = info.bedTempC;
    if (info.dryingTempC > 0) doc["drying_temp"] = info.dryingTempC;
    if (info.dryingTimeH > 0) doc["drying_time_h"] = info.dryingTimeH;

    String jsonPayload;
    serializeJson(doc, jsonPayload);

    if (!lock()) return false;

    bool replaced = false;
    for (auto& p : pending_) {
        if (p.trayUuid == uuid) {
            p.overwrite = p.overwrite || overwrite;
            if (p.overwrite && !overwrite) {
                // Re-serialize preserving overwrite=true
                doc["overwrite"] = true;
                jsonPayload = "";
                serializeJson(doc, jsonPayload);
            }
            p.payloadJson = jsonPayload;
            replaced = true;
            break;
        }
    }
    if (!replaced) {
        pending_.push_back(PendingItem{uuid, overwrite, jsonPayload});
    }

    bool okQueue = savePendingQueueLocked();
    upsertUuidCacheLocked(uuid, overwrite ? String("待覆盖同步") : String(""));
    saveUuidCacheLocked();

    unlock();
    return okQueue;
}

bool LocalStore::peekNextPending(String& outUuid, String& outJsonPayload) {
    outUuid = "";
    outJsonPayload = "";
    bool hasItem = false;
    if (lock()) {
        if (!pending_.empty()) {
            outUuid = pending_[0].trayUuid;
            outJsonPayload = pending_[0].payloadJson;
            hasItem = true;
        }
        unlock();
    }
    return hasItem;
}

void LocalStore::markPendingUploaded(const String& trayUuid, const String& assignedSpoolCode) {
    String upper = trayUuid;
    upper.trim();
    upper.toUpperCase();
    if (!lock()) return;

    for (size_t i = 0; i < pending_.size(); ++i) {
        if (pending_[i].trayUuid == upper) {
            pending_.erase(pending_.begin() + i);
            break;
        }
    }
    savePendingQueueLocked();

    if (assignedSpoolCode.length()) {
        upsertUuidCacheLocked(upper, assignedSpoolCode);
        saveUuidCacheLocked();
    }
    unlock();
}

void LocalStore::dropPendingByUuid(const String& trayUuid) {
    String upper = trayUuid;
    upper.trim();
    upper.toUpperCase();
    if (!lock()) return;

    for (size_t i = 0; i < pending_.size(); ++i) {
        if (pending_[i].trayUuid == upper) {
            pending_.erase(pending_.begin() + i);
            break;
        }
    }
    savePendingQueueLocked();
    unlock();
}

bool LocalStore::saveCatalogTsv(const String& tsv, const String& newVersion) {
    if (tsv.length() < 100) return false;
    if (!lock()) return false;

    String ver = newVersion;
    ver.trim();
    ver.toLowerCase();

    bool wroteData = atomicWriteFile(kCatalogPath, kCatalogTmpPath, tsv);
    bool wroteVer = wroteData && atomicWriteFile(kCatalogVerPath, "/bambu_catalog.ver.tmp", ver);
    if (wroteVer) {
        parseCatalogTsvLocked(tsv.c_str(), tsv.length(), false);
        catalogVersion_ = ver;
    }

    unlock();
    return wroteVer;
}

bool LocalStore::saveUuidCacheTsv(const String& tsv) {
    if (!lock()) return false;

    bool wrote = atomicWriteFile(kUuidCachePath, kUuidCacheTmpPath, tsv);
    if (wrote) {
        parseUuidTsvLocked(tsv);
        for (const auto& p : pending_) {
            upsertUuidCacheLocked(p.trayUuid, p.overwrite ? String("待覆盖同步") : String("待同步"));
        }
        if (!pending_.empty()) {
            saveUuidCacheLocked();
        }
    }

    unlock();
    return wrote;
}
