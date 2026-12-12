#pragma once

#include "bambu_rfid.h"

#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <stddef.h>
#include <vector>

struct CatalogEntry {
    String filaId;
    String colorCode;
    String material;
    String filaType;
    String colorHex;
    String zhName;
};

struct UuidEntry {
    String trayUuid;
    String spoolCode;
};

struct PendingItem {
    String trayUuid;
    bool overwrite = false;
    String payloadJson;
};

/**
 * @brief Thread-safe LittleFS persistence for Bambu catalog, existing UUID cache, and offline queue.
 */
class LocalStore {
public:
    LocalStore() = default;

    bool begin();
    void end();

    String catalogVersion();
    size_t catalogCount();
    size_t uuidCacheCount();
    size_t pendingCount();

    /**
     * @brief Enrich FilamentInfo (colorName, missing material/sub_brand) from the local catalog.
     */
    void enrichFromCatalog(FilamentInfo& info);

    /**
     * @brief Check if trayUuid already exists in cached cloud UUIDs or local pending queue.
     */
    bool findExistingUuid(const String& trayUuid, String& outSpoolCode);

    /**
     * @brief Enqueue a scan result for async cloud upload (persisted in LittleFS).
     */
    bool enqueueSave(const FilamentInfo& info, bool overwrite);

    /**
     * @brief Peek the oldest pending upload item without removing it.
     */
    bool peekNextPending(String& outUuid, String& outJsonPayload);

    /**
     * @brief Mark a pending item uploaded, remove it from queue, and update UUID cache.
     */
    void markPendingUploaded(const String& trayUuid, const String& assignedSpoolCode);

    /**
     * @brief Drop a pending item permanently (e.g. HTTP 400 validation rejection).
     */
    void dropPendingByUuid(const String& trayUuid);

    /**
     * @brief Atomically replace local catalog TSV + version in LittleFS and reload RAM index.
     */
    bool saveCatalogTsv(const String& tsv, const String& newVersion);

    /**
     * @brief Atomically replace local UUID cache TSV in LittleFS while preserving pending UUIDs.
     */
    bool saveUuidCacheTsv(const String& tsv);

private:
    bool lock(uint32_t timeoutMs = 5000);
    void unlock();

    bool atomicWriteFile(const char* finalPath, const char* tmpPath, const String& content);
    size_t parseCatalogTsvLocked(const char* data, size_t len, bool isProgmem);
    void parseUuidTsvLocked(const String& content);
    void loadPendingQueueLocked();
    bool saveUuidCacheLocked();
    bool savePendingQueueLocked();
    void upsertUuidCacheLocked(const String& upperUuid, const String& spoolCode);

    SemaphoreHandle_t mutex_ = nullptr;
    bool mounted_ = false;
    String catalogVersion_;
    std::vector<CatalogEntry> catalog_;
    std::vector<UuidEntry> uuidCache_;
    std::vector<PendingItem> pending_;
};
