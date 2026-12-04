#pragma once

#include "bambu_rfid.h"
#include "bt_transport.h"
#include "pn532_hsu.h"

#include <Arduino.h>
#include <M5Unified.h>
#include <vector>

enum AppPage : uint8_t {
    PAGE_MAIN = 0,
    PAGE_BT_SCAN = 1,
    PAGE_HISTORY = 2,
    PAGE_LOG = 3,
};

class UiApp {
public:
    UiApp(BtTransport& bt, Pn532Hsu& pn532);

    void begin();
    void update();

    void appendLog(const String& msg);
    void triggerDemoFilament();
    void triggerScan(ScanMode mode);
    bool connectScanIndex(size_t index);
    bool connectSavedDevice();
    void disconnectBt();
    void triggerManualRead();

    void printStatus();
    const std::vector<BtDeviceItem>& scanResults() const { return scanResults_; }

private:
    void render();
    void drawTopBar(LovyanGFX& g);
    void drawBottomBar(LovyanGFX& g);
    void drawMainPage(LovyanGFX& g);
    void drawBtScanPage(LovyanGFX& g);
    void drawHistoryPage(LovyanGFX& g);
    void drawLogPage(LovyanGFX& g);
    void drawOverlay(const char* title, const char* subtitle);

    void handleTouch(int x, int y);
    void handleBtnA();
    void handleBtnB();
    void handleBtnC();

    void applyFilamentResult(const FilamentInfo& info, bool playSound);
    void setLedSolid(uint8_t r, uint8_t g, uint8_t b);
    void setLedFilament(const FilamentInfo& info);
    void updateLedIdleOrPulse();

    BtTransport& bt_;
    Pn532Hsu& pn532_;
    M5Canvas canvas_;
    bool hasCanvas_ = false;

    AppPage page_ = PAGE_MAIN;
    ScanMode scanMode_ = SCAN_ALL;
    bool useAltPin_ = false;  // false="1234", true="0000"
    int selectedIdx_ = -1;
    int btPageOffset_ = 0;

    std::vector<BtDeviceItem> scanResults_;
    std::vector<FilamentInfo> history_;
    std::vector<String> logs_;

    FilamentInfo currentFilament_;
    bool hasFilament_ = false;
    uint8_t demoIndex_ = 0;
    String lastPolledUid_;
    String statusHint_;

    uint32_t lastPollMs_ = 0;
    uint32_t lastUiRefreshMs_ = 0;
    uint32_t lastLedTickMs_ = 0;
    uint32_t ledSuccessUntilMs_ = 0;
    bool dirty_ = true;
};
