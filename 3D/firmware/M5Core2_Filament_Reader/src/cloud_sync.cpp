#include "cloud_sync.h"
#include "secrets.h"

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

namespace {
constexpr const char* kUserAgent = "FilamentManager-M5Core2/1.0";
}  // namespace

void CloudSync::begin() {
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(true);
    WiFi.setAutoReconnect(true);
    WiFi.begin(WIFI_SSID, WIFI_PASS);

    shutdownRequested_ = false;
    if (!taskHandle_) {
        xTaskCreatePinnedToCore(taskEntry, "cloudSync", 10240, this, 1, &taskHandle_, 0);
    }
}

void CloudSync::notifyNewPending() {
    nextUploadTryMs_ = 0;
    backoffMs_ = 3000;
    if (taskHandle_) {
        xTaskNotifyGive(taskHandle_);
    }
}

void CloudSync::triggerSyncNow() {
    forceCatalogUuidSync_ = true;
    nextUploadTryMs_ = 0;
    backoffMs_ = 3000;
    if (taskHandle_) {
        xTaskNotifyGive(taskHandle_);
    }
}

void CloudSync::requestShutdown(uint32_t maxWaitMs) {
    shutdownRequested_ = true;
    if (taskHandle_) {
        xTaskNotifyGive(taskHandle_);
    }
    uint32_t start = millis();
    while (busy_ && (millis() - start < maxWaitMs)) {
        delay(25);
    }
}

bool CloudSync::isWifiConnected() const {
    return WiFi.status() == WL_CONNECTED;
}

String CloudSync::wifiStatusText() const {
    wl_status_t st = WiFi.status();
    if (st == WL_CONNECTED) return "Wi-Fi";
    if (st == WL_IDLE_STATUS || st == WL_DISCONNECTED) return "连网中";
    return "离线";
}

void CloudSync::taskEntry(void* arg) {
    static_cast<CloudSync*>(arg)->taskLoop();
}

void CloudSync::taskLoop() {
    bool wasConnected = false;

    while (!shutdownRequested_) {
        bool connected = (WiFi.status() == WL_CONNECTED);

        if (!connected) {
            wasConnected = false;
            initialSyncedForLink_ = false;
            ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1000));
            continue;
        }

        if (!wasConnected) {
            wasConnected = true;
            Serial.printf("[WIFI] Connected: %s (RSSI %d dBm)\n",
                          WiFi.localIP().toString().c_str(), WiFi.RSSI());
        }

        if ((!initialSyncedForLink_ || forceCatalogUuidSync_) && !shutdownRequested_) {
            forceCatalogUuidSync_ = false;
            busy_ = true;
            syncCatalog();
            if (!shutdownRequested_) {
                syncUuids();
            }
            initialSyncedForLink_ = true;
            busy_ = false;
        }

        while (!shutdownRequested_ &&
               WiFi.status() == WL_CONNECTED &&
               store_.pendingCount() > 0 &&
               static_cast<int32_t>(millis() - nextUploadTryMs_) >= 0) {
            String uuid;
            String payload;
            if (!store_.peekNextPending(uuid, payload)) {
                break;
            }

            busy_ = true;
            int httpCode = 0;
            String assignedCode;
            String errMsg;
            bool ok = uploadOnePending(payload, httpCode, assignedCode, errMsg);
            busy_ = false;

            if (ok) {
                store_.markPendingUploaded(uuid, assignedCode);
                backoffMs_ = 3000;
                nextUploadTryMs_ = 0;
                Serial.printf("[SYNC] Uploaded %s -> %s (remaining=%u)\n",
                              uuid.c_str(),
                              assignedCode.length() ? assignedCode.c_str() : "OK",
                              static_cast<unsigned>(store_.pendingCount()));
            } else if (httpCode == 400) {
                store_.dropPendingByUuid(uuid);
                Serial.printf("[SYNC] Dropped invalid payload %s (HTTP 400: %s)\n",
                              uuid.c_str(), errMsg.c_str());
            } else {
                nextUploadTryMs_ = millis() + backoffMs_;
                Serial.printf("[SYNC] Upload deferred %s (HTTP %d %s, retry in %lus)\n",
                              uuid.c_str(), httpCode, errMsg.c_str(),
                              static_cast<unsigned long>(backoffMs_ / 1000));
                if (backoffMs_ < 30000) {
                    backoffMs_ = min<uint32_t>(backoffMs_ * 2, 30000);
                }
                break;
            }
        }

        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1000));
    }

    busy_ = false;
    taskHandle_ = nullptr;
    vTaskDelete(nullptr);
}

void CloudSync::syncCatalog() {
    String localVer = store_.catalogVersion();
    String url = String(CLOUD_BASE_URL) + "/api/ingest/bambu-catalog?format=tsv";
    if (localVer.length()) {
        url += "&version=" + localVer;
    }

    WiFiClientSecure client;
    client.setInsecure();

    HTTPClient http;
    http.setConnectTimeout(6000);
    http.setTimeout(8000);
    http.setUserAgent(kUserAgent);

    const char* headerKeys[] = {"X-Catalog-Version"};
    http.collectHeaders(headerKeys, 1);

    if (!http.begin(client, url)) {
        Serial.println("[SYNC] Catalog http.begin failed");
        return;
    }

    http.addHeader("Authorization", String("Bearer ") + CLOUD_API_TOKEN);
    int code = http.GET();

    if (code == 304) {
        Serial.printf("[SYNC] Catalog up-to-date (ver=%s, count=%u)\n",
                      localVer.c_str(), static_cast<unsigned>(store_.catalogCount()));
    } else if (code == 200) {
        String newVer = http.header("X-Catalog-Version");
        newVer.trim();
        newVer.toLowerCase();
        String body = http.getString();
        if (store_.saveCatalogTsv(body, newVer)) {
            Serial.printf("[SYNC] Catalog updated: ver=%s count=%u bytes=%u\n",
                          newVer.c_str(),
                          static_cast<unsigned>(store_.catalogCount()),
                          static_cast<unsigned>(body.length()));
        } else {
            Serial.println("[SYNC] Catalog save failed");
        }
    } else {
        Serial.printf("[SYNC] Catalog sync HTTP %d (%s)\n",
                      code, http.errorToString(code).c_str());
    }

    http.end();
}

void CloudSync::syncUuids() {
    String url = String(CLOUD_BASE_URL) + "/api/ingest/uuids?format=tsv";

    WiFiClientSecure client;
    client.setInsecure();

    HTTPClient http;
    http.setConnectTimeout(6000);
    http.setTimeout(8000);
    http.setUserAgent(kUserAgent);

    if (!http.begin(client, url)) {
        Serial.println("[SYNC] UUIDs http.begin failed");
        return;
    }

    http.addHeader("Authorization", String("Bearer ") + CLOUD_API_TOKEN);
    int code = http.GET();
    if (code == 200) {
        String body = http.getString();
        if (store_.saveUuidCacheTsv(body)) {
            Serial.printf("[SYNC] UUID cache updated: count=%u bytes=%u\n",
                          static_cast<unsigned>(store_.uuidCacheCount()),
                          static_cast<unsigned>(body.length()));
        }
    } else {
        Serial.printf("[SYNC] UUID sync HTTP %d (%s)\n",
                      code, http.errorToString(code).c_str());
    }

    http.end();
}

bool CloudSync::uploadOnePending(const String& jsonBody,
                                 int& outHttpCode,
                                 String& outAssignedCode,
                                 String& outErr) {
    outHttpCode = 0;
    outAssignedCode = "";
    outErr = "";

    String url = String(CLOUD_BASE_URL) + "/api/ingest/rfid-scan";

    WiFiClientSecure client;
    client.setInsecure();

    HTTPClient http;
    http.setConnectTimeout(6000);
    http.setTimeout(8000);
    http.setUserAgent(kUserAgent);

    if (!http.begin(client, url)) {
        outErr = "http.begin failed";
        return false;
    }

    http.addHeader("Content-Type", "application/json");
    http.addHeader("Authorization", String("Bearer ") + CLOUD_API_TOKEN);
    outHttpCode = http.POST(jsonBody);

    if (outHttpCode == 200 || outHttpCode == 201) {
        String resp = http.getString();
        http.end();

        JsonDocument doc;
        if (!deserializeJson(doc, resp) && (doc["ok"] | false)) {
            outAssignedCode = doc["spool"]["spool_code"] | "";
            return true;
        }
        outErr = "invalid JSON ok";
        return false;
    }

    if (outHttpCode > 0) {
        outErr = http.getString();
        if (outErr.length() > 80) outErr = outErr.substring(0, 80);
    } else {
        outErr = http.errorToString(outHttpCode);
    }
    http.end();
    return false;
}
