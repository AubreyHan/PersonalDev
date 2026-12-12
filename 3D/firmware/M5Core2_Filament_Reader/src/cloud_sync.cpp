#include "cloud_sync.h"
#include "secrets.h"

#include <ArduinoJson.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <stdlib.h>
#include <string.h>

namespace {
constexpr const char* kUserAgent = "FilamentManager-M5Core2/1.0";
constexpr size_t kMaxHttpHeadersBytes = 4096;
constexpr size_t kMaxHttpBodyBytes = 65536;

bool isTimedOut(uint32_t deadlineMs) {
    return static_cast<int32_t>(millis() - deadlineMs) >= 0;
}

bool parseBaseUrl(const char* url, String& outHost, uint16_t& outPort, String& outBasePath) {
    outHost = "";
    outPort = 443;
    outBasePath = "";

    String s = url ? String(url) : String("");
    s.trim();
    int scheme = s.indexOf("://");
    int start = (scheme >= 0) ? (scheme + 3) : 0;
    int slash = s.indexOf('/', start);

    String hostPort;
    if (slash >= 0) {
        hostPort = s.substring(start, slash);
        outBasePath = s.substring(slash);
    } else {
        hostPort = s.substring(start);
    }
    while (outBasePath.endsWith("/")) {
        outBasePath.remove(outBasePath.length() - 1);
    }

    int colon = hostPort.indexOf(':');
    if (colon >= 0) {
        outHost = hostPort.substring(0, colon);
        int parsedPort = hostPort.substring(colon + 1).toInt();
        outPort = (parsedPort > 0 && parsedPort <= 65535) ? static_cast<uint16_t>(parsedPort) : 443;
    } else {
        outHost = hostPort;
    }
    outHost.trim();
    return !outHost.isEmpty();
}

bool writeAllBounded(WiFiClientSecure& client,
                     const uint8_t* data,
                     size_t len,
                     uint32_t ioDeadline,
                     volatile bool& shutdownRequested) {
    size_t sentTotal = 0;
    while (sentTotal < len) {
        if (shutdownRequested || isTimedOut(ioDeadline)) {
            return false;
        }
        size_t chunk = min<size_t>(len - sentTotal, 1024);
        size_t written = client.write(data + sentTotal, chunk);
        if (written > 0) {
            sentTotal += written;
        } else {
            if (!client.connected()) {
                return false;
            }
            delay(5);
        }
    }
    return true;
}

bool parseHttpHeaders(const String& hdrText, int& outHttpCode, int& outContentLength, bool& outChunked) {
    outHttpCode = 0;
    outContentLength = -1;
    outChunked = false;

    int lineStart = 0;
    const int n = hdrText.length();
    bool firstLine = true;
    while (lineStart < n) {
        int lineEnd = hdrText.indexOf('\n', lineStart);
        if (lineEnd < 0) lineEnd = n;
        String line = hdrText.substring(lineStart, lineEnd);
        line.trim();
        lineStart = lineEnd + 1;
        if (line.isEmpty()) continue;

        if (firstLine) {
            firstLine = false;
            if (!line.startsWith("HTTP/")) return false;
            int sp = line.indexOf(' ');
            if (sp < 0) return false;
            outHttpCode = line.substring(sp + 1).toInt();
            if (outHttpCode <= 0) return false;
            continue;
        }

        int colon = line.indexOf(':');
        if (colon <= 0) continue;
        String name = line.substring(0, colon);
        String val = line.substring(colon + 1);
        name.trim();
        val.trim();

        if (name.equalsIgnoreCase("Content-Length")) {
            bool allDigits = val.length() > 0;
            for (size_t i = 0; i < val.length(); ++i) {
                if (val[i] < '0' || val[i] > '9') {
                    allDigits = false;
                    break;
                }
            }
            if (allDigits) {
                outContentLength = val.toInt();
            }
        } else if (name.equalsIgnoreCase("Transfer-Encoding")) {
            val.toLowerCase();
            if (val.indexOf("chunked") >= 0) {
                outChunked = true;
            }
        }
    }
    return outHttpCode > 0;
}

enum ReadChunkStatus : int8_t {
    READ_CHUNK_DATA = 1,
    READ_CHUNK_EOF = 0,
    READ_CHUNK_ERR = -1,
};

/**
 * @brief Poll WiFiClientSecure for readable decrypted bytes within a hard deadline.
 *        Always checks available() before connected() so buffered bytes are never skipped on EOF.
 */
ReadChunkStatus readChunkBounded(WiFiClientSecure& client,
                                 uint32_t ioDeadline,
                                 volatile bool& shutdownRequested,
                                 uint8_t* dstBuf,
                                 size_t maxBytes,
                                 int& outBytesRead,
                                 int& outErrCode,
                                 String& outErrMsg) {
    outBytesRead = 0;
    while (true) {
        if (shutdownRequested) {
            outErrCode = -11;
            outErrMsg = "shutdown";
            return READ_CHUNK_ERR;
        }
        int avail = client.available();
        if (avail > 0) {
            int toRead = min<int>(avail, static_cast<int>(maxBytes));
            int n = client.read(dstBuf, toRead);
            if (n > 0) {
                outBytesRead = n;
                return READ_CHUNK_DATA;
            }
            continue;
        }
        if (!client.connected()) {
            return READ_CHUNK_EOF;
        }
        if (isTimedOut(ioDeadline)) {
            outErrCode = -11;
            outErrMsg = "read timeout";
            return READ_CHUNK_ERR;
        }
        delay(5);
    }
}

bool readHttpHeadersBounded(WiFiClientSecure& client,
                            uint32_t ioDeadline,
                            volatile bool& shutdownRequested,
                            String& outHdrText,
                            String& outExtraBody,
                            int& outErrCode,
                            String& outErrMsg) {
    String hdrBuf;
    hdrBuf.reserve(512);
    uint8_t rxBuf[512];

    while (true) {
        int n = 0;
        ReadChunkStatus st = readChunkBounded(
            client, ioDeadline, shutdownRequested, rxBuf, sizeof(rxBuf), n, outErrCode, outErrMsg);
        if (st == READ_CHUNK_EOF) {
            outErrCode = -5;
            outErrMsg = "connection lost before headers";
            return false;
        }
        if (st == READ_CHUNK_ERR) {
            if (outErrMsg == "read timeout") outErrMsg = "header read timeout";
            return false;
        }
        if (hdrBuf.length() + static_cast<size_t>(n) > kMaxHttpHeadersBytes) {
            outErrCode = -11;
            outErrMsg = "header too large";
            return false;
        }
        hdrBuf.concat(reinterpret_cast<const char*>(rxBuf), n);
        int hdrEnd = hdrBuf.indexOf("\r\n\r\n");
        if (hdrEnd >= 0) {
            outHdrText = hdrBuf.substring(0, hdrEnd);
            outExtraBody = hdrBuf.substring(hdrEnd + 4);
            return true;
        }
    }
}

ReadChunkStatus refillRawBufferBounded(WiFiClientSecure& client,
                                       uint32_t ioDeadline,
                                       volatile bool& shutdownRequested,
                                       String& rawBody,
                                       size_t& parsePos,
                                       int& outErrCode,
                                       String& outErrMsg) {
    if (parsePos > 0) {
        rawBody.remove(0, parsePos);
        parsePos = 0;
    }

    uint8_t rxBuf[512];
    int n = 0;
    ReadChunkStatus st = readChunkBounded(
        client, ioDeadline, shutdownRequested, rxBuf, sizeof(rxBuf), n, outErrCode, outErrMsg);
    if (st != READ_CHUNK_DATA) {
        if (st == READ_CHUNK_ERR && outErrMsg == "read timeout") {
            outErrMsg = "body read timeout";
        }
        return st;
    }
    if (rawBody.length() + static_cast<size_t>(n) > kMaxHttpBodyBytes) {
        outErrCode = -11;
        outErrMsg = "response too large";
        return READ_CHUNK_ERR;
    }
    rawBody.concat(reinterpret_cast<const char*>(rxBuf), n);
    return READ_CHUNK_DATA;
}

bool readChunkedBodyBounded(WiFiClientSecure& client,
                            uint32_t ioDeadline,
                            volatile bool& shutdownRequested,
                            String& rawBody,
                            String& outRespBody,
                            int& outErrCode,
                            String& outErrMsg) {
    size_t parsePos = 0;
    while (true) {
        int crlf = rawBody.indexOf("\r\n", parsePos);
        while (crlf < 0) {
            ReadChunkStatus st = refillRawBufferBounded(
                client, ioDeadline, shutdownRequested, rawBody, parsePos, outErrCode, outErrMsg);
            if (st != READ_CHUNK_DATA) {
                if (st == READ_CHUNK_EOF) {
                    outErrCode = -11;
                    outErrMsg = "chunk header EOF";
                }
                return false;
            }
            crlf = rawBody.indexOf("\r\n", parsePos);
        }

        String lenLine = rawBody.substring(parsePos, crlf);
        int semi = lenLine.indexOf(';');
        if (semi >= 0) {
            lenLine = lenLine.substring(0, semi);
        }
        lenLine.trim();
        char* endPtr = nullptr;
        unsigned long chunkLen = lenLine.length() ? strtoul(lenLine.c_str(), &endPtr, 16) : 0;
        if (lenLine.isEmpty() || endPtr == lenLine.c_str() || *endPtr != '\0') {
            outErrCode = -11;
            outErrMsg = "invalid chunk size";
            return false;
        }
        parsePos = static_cast<size_t>(crlf) + 2;

        if (chunkLen == 0) {
            return true;
        }
        if (chunkLen > kMaxHttpBodyBytes || outRespBody.length() + chunkLen > kMaxHttpBodyBytes) {
            outErrCode = -11;
            outErrMsg = "response too large";
            return false;
        }

        while (rawBody.length() - parsePos < chunkLen + 2) {
            ReadChunkStatus st = refillRawBufferBounded(
                client, ioDeadline, shutdownRequested, rawBody, parsePos, outErrCode, outErrMsg);
            if (st != READ_CHUNK_DATA) {
                if (st == READ_CHUNK_EOF) {
                    outErrCode = -11;
                    outErrMsg = "incomplete chunk";
                }
                return false;
            }
        }

        outRespBody.concat(rawBody.c_str() + parsePos, static_cast<unsigned int>(chunkLen));
        parsePos += chunkLen + 2;
        if (parsePos >= 512) {
            rawBody.remove(0, parsePos);
            parsePos = 0;
        }
    }
}

bool readFixedBodyBounded(WiFiClientSecure& client,
                          uint32_t ioDeadline,
                          volatile bool& shutdownRequested,
                          int contentLength,
                          String& rawBody,
                          String& outRespBody,
                          int& outErrCode,
                          String& outErrMsg) {
    if (static_cast<size_t>(contentLength) > kMaxHttpBodyBytes) {
        outErrCode = -11;
        outErrMsg = "response too large";
        return false;
    }

    const size_t targetLen = static_cast<size_t>(contentLength);
    outRespBody.reserve(targetLen + 1);
    if (rawBody.length() > 0) {
        size_t take = min<size_t>(rawBody.length(), targetLen);
        outRespBody.concat(rawBody.c_str(), static_cast<unsigned int>(take));
        rawBody = "";
    }

    uint8_t rxBuf[512];
    while (outRespBody.length() < targetLen) {
        size_t want = min<size_t>(targetLen - outRespBody.length(), sizeof(rxBuf));
        int n = 0;
        ReadChunkStatus st = readChunkBounded(
            client, ioDeadline, shutdownRequested, rxBuf, want, n, outErrCode, outErrMsg);
        if (st == READ_CHUNK_EOF) {
            outErrCode = -11;
            outErrMsg = "incomplete body";
            return false;
        }
        if (st == READ_CHUNK_ERR) {
            if (outErrMsg == "read timeout") outErrMsg = "body read timeout";
            return false;
        }
        outRespBody.concat(reinterpret_cast<const char*>(rxBuf), n);
    }
    return true;
}

bool readEofBodyBounded(WiFiClientSecure& client,
                        uint32_t ioDeadline,
                        volatile bool& shutdownRequested,
                        String& rawBody,
                        String& outRespBody,
                        int& outErrCode,
                        String& outErrMsg) {
    if (rawBody.length() > kMaxHttpBodyBytes) {
        outErrCode = -11;
        outErrMsg = "response too large";
        return false;
    }

    outRespBody = rawBody;
    rawBody = "";
    uint8_t rxBuf[512];

    while (true) {
        int n = 0;
        ReadChunkStatus st = readChunkBounded(
            client, ioDeadline, shutdownRequested, rxBuf, sizeof(rxBuf), n, outErrCode, outErrMsg);
        if (st == READ_CHUNK_EOF) {
            return true;
        }
        if (st == READ_CHUNK_ERR) {
            if (outErrMsg == "read timeout") outErrMsg = "body read timeout";
            return false;
        }
        if (outRespBody.length() + static_cast<size_t>(n) > kMaxHttpBodyBytes) {
            outErrCode = -11;
            outErrMsg = "response too large";
            return false;
        }
        outRespBody.concat(reinterpret_cast<const char*>(rxBuf), n);
    }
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
        bool needSync = forceCatalogUuidSync_ ||
                        (!initialSyncedForLink_ && static_cast<int32_t>(now - nextInitialSyncRetryMs_) >= 0);
        if (needSync && !shutdownRequested_ && !rfPaused_) {
            forceCatalogUuidSync_ = false;
            busy_ = true;
            bool ok = syncBundle();
            busy_ = false;
            if (ok) {
                initialSyncedForLink_ = true;
            } else {
                nextInitialSyncRetryMs_ = millis() + 15000;
            }
        }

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

bool CloudSync::httpsRequest(const char* method,
                             const String& pathAndQuery,
                             const String& reqBody,
                             int& outHttpCode,
                             String& outRespBody,
                             String& outErr,
                             uint32_t& outElapsedMs,
                             uint32_t ioTimeoutMs) {
    outHttpCode = 0;
    outRespBody = "";
    outErr = "";
    outElapsedMs = 0;

    String host;
    uint16_t port = 443;
    String basePath;
    if (!parseBaseUrl(CLOUD_BASE_URL, host, port, basePath)) {
        outHttpCode = -1;
        outErr = "invalid URL";
        return false;
    }

    String normPath = pathAndQuery;
    if (!normPath.startsWith("/")) {
        normPath = String("/") + normPath;
    }
    String fullPath = basePath + normPath;

    IPAddress resolvedIp;
    if (!WiFi.hostByName(host.c_str(), resolvedIp)) {
        Serial.printf("[SYNC] DNS lookup failed for %s\n", host.c_str());
        outHttpCode = -1;
        outErr = "DNS failed";
        return false;
    }
    Serial.printf("[SYNC] DNS %s -> %s\n", host.c_str(), resolvedIp.toString().c_str());

    WiFi.setSleep(false);
    uint32_t t0 = millis();
    bool reqOk = false;

    {
        WiFiClientSecure client;
        client.setInsecure();
        client.setTimeout(12);
        client.setHandshakeTimeout(15);

        do {
            if (!client.connect(resolvedIp, port, host.c_str(), nullptr, nullptr, nullptr)) {
                char sslErr[96] = {};
                int sslCode = client.lastError(sslErr, sizeof(sslErr));
                outElapsedMs = millis() - t0;
                Serial.printf("[SYNC] %s %s connect failed (%lums) | SSL err=%d (%s)\n",
                              method,
                              fullPath.c_str(),
                              static_cast<unsigned long>(outElapsedMs),
                              sslCode,
                              sslErr);
                outHttpCode = -1;
                outErr = "TLS connect failed";
                break;
            }

            uint32_t ioDeadline = millis() + ioTimeoutMs;
            String reqHdr;
            reqHdr.reserve(256);
            reqHdr += method;
            reqHdr += ' ';
            reqHdr += fullPath;
            reqHdr += " HTTP/1.1\r\nHost: ";
            reqHdr += host;
            if (port != 443) {
                reqHdr += ':';
                reqHdr += String(port);
            }
            reqHdr += "\r\nUser-Agent: ";
            reqHdr += kUserAgent;
            reqHdr += "\r\nAuthorization: Bearer ";
            reqHdr += CLOUD_API_TOKEN;
            reqHdr += "\r\nAccept-Encoding: identity\r\nConnection: close\r\n";
            if (reqBody.length() > 0) {
                reqHdr += "Content-Type: application/json\r\nContent-Length: ";
                reqHdr += String(reqBody.length());
                reqHdr += "\r\n";
            }
            reqHdr += "\r\n";

            if (!writeAllBounded(client,
                                 reinterpret_cast<const uint8_t*>(reqHdr.c_str()),
                                 reqHdr.length(),
                                 ioDeadline,
                                 shutdownRequested_)) {
                outHttpCode = -2;
                outErr = shutdownRequested_ ? "shutdown" : "write failed";
                break;
            }
            if (reqBody.length() > 0 &&
                !writeAllBounded(client,
                                 reinterpret_cast<const uint8_t*>(reqBody.c_str()),
                                 reqBody.length(),
                                 ioDeadline,
                                 shutdownRequested_)) {
                outHttpCode = -3;
                outErr = shutdownRequested_ ? "shutdown" : "write body failed";
                break;
            }

            String hdrText;
            String rawBody;
            int ioErrCode = 0;
            if (!readHttpHeadersBounded(
                    client, ioDeadline, shutdownRequested_, hdrText, rawBody, ioErrCode, outErr)) {
                outHttpCode = ioErrCode;
                break;
            }

            int contentLength = -1;
            bool isChunked = false;
            if (!parseHttpHeaders(hdrText, outHttpCode, contentLength, isChunked)) {
                outHttpCode = -7;
                outErr = "invalid HTTP status";
                break;
            }
            hdrText = "";

            if (outHttpCode == 204 || outHttpCode == 304) {
                contentLength = 0;
            }

            bool bodyOk = false;
            if (isChunked) {
                bodyOk = readChunkedBodyBounded(
                    client, ioDeadline, shutdownRequested_, rawBody, outRespBody, ioErrCode, outErr);
            } else if (contentLength >= 0) {
                bodyOk = readFixedBodyBounded(
                    client, ioDeadline, shutdownRequested_, contentLength, rawBody, outRespBody, ioErrCode, outErr);
            } else {
                bodyOk = readEofBodyBounded(
                    client, ioDeadline, shutdownRequested_, rawBody, outRespBody, ioErrCode, outErr);
            }

            if (!bodyOk) {
                outHttpCode = ioErrCode;
                break;
            }
            reqOk = true;
        } while (false);

        client.stop();
    }

    WiFi.setSleep(true);
    outElapsedMs = millis() - t0;
    return reqOk;
}

bool CloudSync::syncBundle() {
    String localVer = store_.catalogVersion();
    String path = "/api/ingest/sync-bundle";
    if (localVer.length()) {
        path += "?version=" + localVer;
    }

    int code = 0;
    String body;
    String httpErr;
    uint32_t dt = 0;

    Serial.printf("[SYNC] GET sync-bundle start (heap=%u)\n", ESP.getFreeHeap());
    bool ioOk = httpsRequest("GET", path, "", code, body, httpErr, dt, 18000);
    if (!ioOk || code != 200) {
        if (code > 0 && httpErr.isEmpty()) {
            httpErr = body.length() > 80 ? body.substring(0, 80) : body;
        }
        Serial.printf("[SYNC] sync-bundle HTTP %d (%s, %lums)\n",
                      code, httpErr.c_str(), static_cast<unsigned long>(dt));
        return false;
    }

    JsonDocument doc;
    DeserializationError jErr = deserializeJson(doc, body);
    body = "";  // release raw JSON buffer early
    if (jErr || !(doc["ok"] | false)) {
        Serial.printf("[SYNC] sync-bundle JSON error: %s\n", jErr ? jErr.c_str() : "ok=false");
        return false;
    }

    String catVer = doc["catalog_version"] | "";
    bool unchanged = doc["catalog_unchanged"] | false;
    int catCount = doc["catalog_count"] | 0;
    const char* catTsv = doc["catalog_tsv"];

    if (!unchanged && catTsv && strlen(catTsv) >= 100) {
        if (store_.saveCatalogTsv(String(catTsv), catVer)) {
            Serial.printf("[SYNC] Catalog updated: ver=%s count=%u (%lums)\n",
                          catVer.c_str(),
                          static_cast<unsigned>(store_.catalogCount()),
                          static_cast<unsigned long>(dt));
        } else {
            Serial.println("[SYNC] Catalog save failed");
            return false;
        }
    } else {
        Serial.printf("[SYNC] Catalog up-to-date (ver=%s, count=%d, %lums)\n",
                      catVer.c_str(), catCount, static_cast<unsigned long>(dt));
    }

    const char* uuidsTsv = doc["uuids_tsv"];
    if (uuidsTsv != nullptr) {
        if (store_.saveUuidCacheTsv(String(uuidsTsv))) {
            Serial.printf("[SYNC] UUID cache updated: count=%u (%lums)\n",
                          static_cast<unsigned>(store_.uuidCacheCount()),
                          static_cast<unsigned long>(dt));
            return true;
        }
        Serial.println("[SYNC] UUID cache save failed");
        return false;
    }

    return true;
}

bool CloudSync::uploadOnePending(const String& jsonBody,
                                 int& outHttpCode,
                                 String& outAssignedCode,
                                 String& outErr) {
    outHttpCode = 0;
    outAssignedCode = "";
    outErr = "";

    String resp;
    uint32_t dt = 0;
    Serial.printf("[SYNC] POST rfid-scan start (len=%u, heap=%u)\n",
                  static_cast<unsigned>(jsonBody.length()),
                  ESP.getFreeHeap());
    bool ioOk = httpsRequest("POST", "/api/ingest/rfid-scan", jsonBody, outHttpCode, resp, outErr, dt, 15000);
    if (!ioOk) {
        Serial.printf("[SYNC] POST rfid-scan failed (code=%d %s, %lums)\n",
                      outHttpCode, outErr.c_str(), static_cast<unsigned long>(dt));
        return false;
    }

    if (outHttpCode == 200 || outHttpCode == 201) {
        JsonDocument doc;
        if (!deserializeJson(doc, resp) && (doc["ok"] | false)) {
            outAssignedCode = doc["spool"]["spool_code"] | "";
            Serial.printf("[SYNC] POST rfid-scan HTTP %d (%lums)\n",
                          outHttpCode, static_cast<unsigned long>(dt));
            return true;
        }
        outErr = "invalid JSON ok";
        return false;
    }

    outErr = resp;
    if (outErr.length() > 80) {
        outErr = outErr.substring(0, 80);
    }
    return false;
}
