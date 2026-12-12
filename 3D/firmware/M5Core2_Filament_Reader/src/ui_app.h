#pragma once

#include "bambu_rfid.h"
#include "pn532_hsu.h"
#include "uart_transport.h"

#include <Arduino.h>
#include <M5Unified.h>
#include <vector>

enum AppPage : uint8_t {
    PAGE_MAIN = 0,
    PAGE_HISTORY = 1,
    PAGE_LOG = 2,
};

class UiApp {
public:
    UiApp(UartTransport& uart, Pn532Hsu& pn532);

    void begin();
    void update();

    void appendLog(const String& msg);
    bool probePortC(bool showOverlay = true);
    void triggerDemoFilament();
    void triggerManualRead();
    void printStatus();

private:
    void render();
    void drawTopBar(LovyanGFX& g);
    void drawBottomBar(LovyanGFX& g);
    void drawMainPage(LovyanGFX& g);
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

    UartTransport& uart_;
    Pn532Hsu& pn532_;
    M5Canvas canvas_;
    bool hasCanvas_ = false;

    AppPage page_ = PAGE_MAIN;

    std::vector<FilamentInfo> history_;
    std::vector<String> logs_;

    FilamentInfo currentFilament_;
    bool hasFilament_ = false;
    uint8_t demoIndex_ = 0;
    uint8_t emptyPollStreak_ = 0;
    String lastPolledUid_;
    String statusHint_;

    uint32_t lastPollMs_ = 0;
    uint32_t lastUiRefreshMs_ = 0;
    uint32_t lastLedTickMs_ = 0;
    uint32_t ledSuccessUntilMs_ = 0;
    bool dirty_ = true;
};
