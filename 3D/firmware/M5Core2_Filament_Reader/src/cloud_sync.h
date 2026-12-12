#pragma once

#include "local_store.h"

#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

/**
 * @brief Async Wi-Fi + FilamentManager HTTPS sync task running on Core 0.
 */
class CloudSync {
public:
    explicit CloudSync(LocalStore& store) : store_(store) {}

    void begin();
    void notifyNewPending();
    void triggerSyncNow();
    void setRfReadingPaused(bool paused);
    void requestShutdown(uint32_t maxWaitMs = 4000);

    bool isWifiConnected() const;
    bool isBusy() const { return busy_; }
    String wifiStatusText() const;

private:
    static void taskEntry(void* arg);
    void taskLoop();

    bool syncBundle();
    bool uploadOnePending(const String& jsonBody,
                          int& outHttpCode,
                          String& outAssignedCode,
                          String& outErr);
    bool httpsRequest(const char* method,
                      const String& pathAndQuery,
                      const String& reqBody,
                      int& outHttpCode,
                      String& outRespBody,
                      String& outErr,
                      uint32_t& outElapsedMs,
                      uint32_t ioTimeoutMs = 15000);

    LocalStore& store_;
    TaskHandle_t taskHandle_ = nullptr;
    volatile bool shutdownRequested_ = false;
    volatile bool busy_ = false;
    volatile bool rfPaused_ = false;
    volatile bool forceCatalogUuidSync_ = false;
    bool initialSyncedForLink_ = false;
    uint32_t nextInitialSyncRetryMs_ = 0;
    uint32_t nextUploadTryMs_ = 0;
    uint32_t backoffMs_ = 3000;
};
