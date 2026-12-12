#include "cloud_sync.h"
#include "secrets.h"

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

namespace {
constexpr const char* kUserAgent = "FilamentManager-M5Core2/1.0";

String extractHost(const char* url) {
    String s = url ? String(url) : String("");
    int scheme = s.indexOf("://");
    int start = (scheme >= 0) ? (scheme + 3) : 0;
    int slash = s.indexOf('/', start);
    int colon = s.indexOf(':', start);
    int end = s.length();
    if (slash >= 0 && slash < end) end = slash;
    if (colon >= 0 && colon < end) end = colon;
    return s.substring(start, end);
}

void prepareHttpSession(WiFiClientSecure& client, HTTPClient& http) {
    client.setInsecure();
    client.setHandshakeTimeout(15);
    client.setTimeout(12);
    http.setReuse(true);
    http.setConnectTimeout(10000);
    http.setTimeout(12000);
    http.setUserAgent(kUserAgent);
}
}  // namespace

void CloudSync::begin() {
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(true);
    WiFi.setAutoReconnect(true);
    WiFi.begin(WIFI_SSID, WIFI_PASS);

    shutdownRequested_ = false;
    if (!taskHandle_) {
        xTaskCreatePinnedToCore(taskEntry, "cloudSync", 12288, this, 1, &taskHandle_, 0);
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
    nextInitialSyncRetryMs_ = 0;
    nextUploadTryMs_ = 0;
    backoffMs_ = 3000;
    if (taskHandle_) {
        xTaskNotifyGive(taskHandle_);
    }
}

void CloudSync::setRfReadingPaused(bool paused) {
    rfPaused_ = paused;
    if (!paused && taskHandle_) {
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
            nextInitialSyncRetryMs_ = 0;
            ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1000));
            continue;
        }

        if (!wasConnected) {
            wasConnected = true;
            Serial.printf("[WIFI] Connected: ip=%s gw=%s dns=%s rssi=%d\n",
                          WiFi.localIP().toString().c_str(),
                          WiFi.gatewayIP().toString().c_str(),
                          WiFi.dnsIP().toString().c_str(),
                          WiFi.RSSI());
        }

        if (rfPaused_) {
            ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(100));
            continue;
        }

        uint32_t now = millis();
        bool needCatalogSync = forceCatalogUuidSync_ ||
                               (!initialSyncedForLink_ && static_cast<int32_t>(now - nextInitialSyncRetryMs_) >= 0);
        if (needCatalogSync && !shutdownRequested_ && !rfPaused_) {
            forceCatalogUuidSync_ = false;
            busy_ = true;
            WiFi.setSleep(false);
            {
                WiFiClientSecure client;
                HTTPClient http;
                prepareHttpSession(client, http);

                bool catOk = syncCatalog(client, http);
                bool uuidOk = (catOk && !shutdownRequested_ && !rfPaused_) ? syncUuids(client, http) : false;
                http.end();
                client.stop();

                if (catOk && uuidOk) {
                    initialSyncedForLink_ = true;
                } else {
                    nextInitialSyncRetryMs_ = millis() + 15000;
                }
            }
            WiFi.setSleep(true);
            busy_ = false;
        }

        if (!shutdownRequested_ &&
            !rfPaused_ &&
            WiFi.status() == WL_CONNECTED &&
            store_.pendingCount() > 0 &&
            static_cast<int32_t>(millis() - nextUploadTryMs_) >= 0) {
            busy_ = true;
            WiFi.setSleep(false);
            {
                WiFiClientSecure client;
                HTTPClient http;
                prepareHttpSession(client, http);

                while (!shutdownRequested_ &&
                       !rfPaused_ &&
                       WiFi.status() == WL_CONNECTED &&
                       store_.pendingCount() > 0 &&
                       static_cast<int32_t>(millis() - nextUploadTryMs_) >= 0) {
                    String uuid;
                    String payload;
                    if (!store_.peekNextPending(uuid, payload)) {
                        break;
                    }

                    int httpCode = 0;
                    String assignedCode;
                    String errMsg;
                    bool ok = uploadOnePending(client, http, payload, httpCode, assignedCode, errMsg);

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

                http.end();
                client.stop();
            }
            WiFi.setSleep(true);
            busy_ = false;
        }

        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1000));
    }

    busy_ = false;
    taskHandle_ = nullptr;
    vTaskDelete(nullptr);
}

bool CloudSync::syncCatalog(WiFiClientSecure& client, HTTPClient& http) {
    String host = extractHost(CLOUD_BASE_URL);
    IPAddress resolvedIp;
    if (WiFi.hostByName(host.c_str(), resolvedIp)) {
        Serial.printf("[SYNC] DNS %s -> %s\n", host.c_str(), resolvedIp.toString().c_str());
    } else {
        Serial.printf("[SYNC] DNS lookup failed for %s\n", host.c_str());
    }

    String localVer = store_.catalogVersion();
    String url = String(CLOUD_BASE_URL) + "/api/ingest/bambu-catalog?format=tsv";
    if (localVer.length()) {
        url += "&version=" + localVer;
    }

    const char* headerKeys[] = {"X-Catalog-Version"};
    http.collectHeaders(headerKeys, 1);

    if (!http.begin(client, url)) {
        Serial.println("[SYNC] Catalog http.begin failed");
        return false;
    }

    http.addHeader("Authorization", String("Bearer ") + CLOUD_API_TOKEN);
    Serial.printf("[SYNC] GET catalog start (heap=%u)\n", ESP.getFreeHeap());
    uint32_t t0 = millis();
    int code = http.GET();
    uint32_t dt = millis() - t0;

    bool ok = false;
    if (code == 304) {
        Serial.printf("[SYNC] Catalog up-to-date (ver=%s, count=%u, %lums)\n",
                      localVer.c_str(), static_cast<unsigned>(store_.catalogCount()),
                      static_cast<unsigned long>(dt));
        ok = true;
    } else if (code == 200) {
        String newVer = http.header("X-Catalog-Version");
        newVer.trim();
        newVer.toLowerCase();
        String body = http.getString();
        if (store_.saveCatalogTsv(body, newVer)) {
            Serial.printf("[SYNC] Catalog updated: ver=%s count=%u bytes=%u (%lums)\n",
                          newVer.c_str(),
                          static_cast<unsigned>(store_.catalogCount()),
                          static_cast<unsigned>(body.length()),
                          static_cast<unsigned long>(dt));
            ok = true;
        } else {
            Serial.println("[SYNC] Catalog save failed");
        }
    } else {
        char sslErr[96] = {};
        int err = client.lastError(sslErr, sizeof(sslErr));
        Serial.printf("[SYNC] Catalog sync HTTP %d (%s, %lums) | SSL err=%d (%s)\n",
                      code, http.errorToString(code).c_str(),
                      static_cast<unsigned long>(dt), err, sslErr);
    }

    http.end();
    return ok;
}

bool CloudSync::syncUuids(WiFiClientSecure& client, HTTPClient& http) {
    String url = String(CLOUD_BASE_URL) + "/api/ingest/uuids?format=tsv";

    if (!http.begin(client, url)) {
        Serial.println("[SYNC] UUIDs http.begin failed");
        return false;
    }

    http.addHeader("Authorization", String("Bearer ") + CLOUD_API_TOKEN);
    uint32_t t0 = millis();
    int code = http.GET();
    uint32_t dt = millis() - t0;

    bool ok = false;
    if (code == 200) {
        String body = http.getString();
        if (store_.saveUuidCacheTsv(body)) {
            Serial.printf("[SYNC] UUID cache updated: count=%u bytes=%u (%lums)\n",
                          static_cast<unsigned>(store_.uuidCacheCount()),
                          static_cast<unsigned>(body.length()),
                          static_cast<unsigned long>(dt));
            ok = true;
        } else {
            Serial.println("[SYNC] UUID cache save failed");
        }
    } else {
        char sslErr[96] = {};
        int err = client.lastError(sslErr, sizeof(sslErr));
        Serial.printf("[SYNC] UUID sync HTTP %d (%s, %lums) | SSL err=%d (%s)\n",
                      code, http.errorToString(code).c_str(),
                      static_cast<unsigned long>(dt), err, sslErr);
    }

    http.end();
    return ok;
}

bool CloudSync::uploadOnePending(WiFiClientSecure& client,
                                 HTTPClient& http,
                                 const String& jsonBody,
                                 int& outHttpCode,
                                 String& outAssignedCode,
                                 String& outErr) {
    outHttpCode = 0;
    outAssignedCode = "";
    outErr = "";

    String url = String(CLOUD_BASE_URL) + "/api/ingest/rfid-scan";

    if (!http.begin(client, url)) {
        outErr = "http.begin failed";
        return false;
    }

    http.addHeader("Content-Type", "application/json");
    http.addHeader("Authorization", String("Bearer ") + CLOUD_API_TOKEN);
    uint32_t t0 = millis();
    outHttpCode = http.POST(jsonBody);
    uint32_t dt = millis() - t0;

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
        char sslErr[96] = {};
        int err = client.lastError(sslErr, sizeof(sslErr));
        Serial.printf("[SYNC] Upload SSL err=%d (%s, %lums)\n",
                      err, sslErr, static_cast<unsigned long>(dt));
        outErr = http.errorToString(outHttpCode);
    }
    http.end();
    return false;
}
