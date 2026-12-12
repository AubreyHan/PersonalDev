#pragma once

#include "bambu_rfid.h"
#include "cloud_sync.h"
#include "local_store.h"
#include "pn532_hsu.h"
#include "uart_transport.h"

#include <Arduino.h>
#include <M5Unified.h>

enum UiState : uint8_t {
    STATE_IDLE = 0,
    STATE_WAITING_CARD = 1,
    STATE_SHOW_RESULT = 2,
};

class UiApp {
public:
    UiApp(UartTransport& uart, Pn532Hsu& pn532, LocalStore& store, CloudSync& sync);

    void begin();
    void update();

    void pressBtnA();
    void pressBtnB();
    void pressBtnC();
    void touchActivity();
    void printStatus();

private:
    void enterReadingMode();
    bool probePortC(bool showOverlay);
    void turnOffNeoPixels();
    void performAutoPowerOff();
    void showToast(const String& msg, uint32_t durationMs = 2500);

    void handleTouch(int x, int y);
    void render();
    void drawTopBar(LovyanGFX& g);
    void drawBottomBar(LovyanGFX& g);
    void drawIdlePage(LovyanGFX& g);
    void drawWaitingPage(LovyanGFX& g);
    void drawResultPage(LovyanGFX& g);
    void drawOverlay(const char* title, const char* subtitle);

    UartTransport& uart_;
    Pn532Hsu& pn532_;
    LocalStore& store_;
    CloudSync& sync_;

    M5Canvas canvas_;
    bool hasCanvas_ = false;
    UiState state_ = STATE_IDLE;

    FilamentInfo currentFilament_;
    bool isDuplicate_ = false;
    String dupSpoolCode_;

    String waitRemoveUid_;
    uint8_t emptyStreak_ = 0;
    String rfHint_;
    String toastMsg_;
    uint32_t toastUntilMs_ = 0;

    uint32_t lastActivityMs_ = 0;
    uint32_t lastPollMs_ = 0;
    uint32_t lastProbeAttemptMs_ = 0;
    uint32_t lastUiRefreshMs_ = 0;
    size_t lastTopPending_ = 0;
    String lastTopWifi_;
    bool dirty_ = true;
};
