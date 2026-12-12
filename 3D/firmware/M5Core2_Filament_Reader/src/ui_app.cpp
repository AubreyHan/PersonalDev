#include "ui_app.h"

#include <WiFi.h>
#include <esp32-hal-rmt.h>
#include <esp_sleep.h>
#include <stdio.h>

namespace {

constexpr uint8_t kNeoPixelPin = 25;

constexpr uint32_t kAutoPowerOffMs = 300000UL;  // 5 minutes inactivity
constexpr uint32_t kPollIntervalMs = 500;
constexpr uint32_t kReprobeIntervalMs = 2000;

constexpr uint16_t kColBg = 0x10A2;       // Dark slate
constexpr uint16_t kColPanel = 0x18E3;    // Card background
constexpr uint16_t kColBar = 0x0841;      // Top/bottom bar
constexpr uint16_t kColAccent = 0x051D;   // Cyan-blue
constexpr uint16_t kColGreen = 0x1D47;    // Save green
constexpr uint16_t kColYellow = 0xFD20;   // Overwrite amber
constexpr uint16_t kColRed = 0xB8E4;      // Discard dark red
constexpr uint16_t kColTextGreen = 0x3FE9;
constexpr uint16_t kColTextYellow = 0xFE60;
constexpr uint16_t kColTextRed = 0xF9C7;
constexpr uint16_t kColMuted = 0x9CD3;

uint16_t rgbaToRgb565(uint32_t rgba) {
    uint8_t r = (rgba >> 24) & 0xFF;
    uint8_t g = (rgba >> 16) & 0xFF;
    uint8_t b = (rgba >> 8) & 0xFF;
    return M5.Display.color565(r, g, b);
}

struct PortCPinPair {
    int rxPin;
    int txPin;
    const char* label;
};

}  // namespace

UiApp::UiApp(UartTransport& uart, Pn532Hsu& pn532, LocalStore& store, CloudSync& sync)
    : uart_(uart), pn532_(pn532), store_(store), sync_(sync), canvas_(&M5.Display) {}

void UiApp::begin() {
    lastActivityMs_ = millis();

    canvas_.setPsram(true);
    canvas_.setColorDepth(16);
    hasCanvas_ = canvas_.createSprite(320, 240);
    if (!hasCanvas_) {
        canvas_.setColorDepth(8);
        hasCanvas_ = canvas_.createSprite(320, 240);
    }

    dirty_ = true;
    render();
}

void UiApp::touchActivity() {
    lastActivityMs_ = millis();
}

void UiApp::turnOffNeoPixels() {
    rmt_obj_t* rmt = rmtInit(kNeoPixelPin, RMT_TX_MODE, RMT_MEM_256);
    if (!rmt) return;
    rmtSetTick(rmt, 100.0f);  // 100ns tick -> WS2812 T0H=400ns, T0L=800ns
    rmt_data_t zeroBits[240];
    for (int i = 0; i < 240; ++i) {
        zeroBits[i].level0 = 1;
        zeroBits[i].duration0 = 4;
        zeroBits[i].level1 = 0;
        zeroBits[i].duration1 = 8;
    }
    rmtWriteBlocking(rmt, zeroBits, 240);
    rmtDeinit(rmt);
}

void UiApp::showToast(const String& msg, uint32_t durationMs) {
    toastMsg_ = msg;
    toastUntilMs_ = millis() + durationMs;
    dirty_ = true;
}

bool UiApp::probePortC(bool showOverlay) {
    if (!M5.Power.getExtOutput()) {
        M5.Power.setExtOutput(true);
        delay(180);
    }
    turnOffNeoPixels();

    pn532_.invalidate();
    if (showOverlay) {
        drawOverlay("正在连接读卡器", "Port C 握手 PN532...");
    }

    static const PortCPinPair kCandidates[] = {
        {14, 13, "Port C"},
        {13, 14, "Port C alt"},
    };

    for (const auto& c : kCandidates) {
        uart_.begin(c.rxPin, c.txPin, c.label, 115200);
        delay(25);
        if (pn532_.wakeupAndInit()) {
            Serial.printf("[PORTC] Ready: %s (RX=G%d, TX=G%d)\n",
                          pn532_.firmwareVersion().c_str(), c.rxPin, c.txPin);
            dirty_ = true;
            return true;
        }
    }

    uart_.end();
    Serial.println("[PORTC] PN532 not detected on Port C (G13/G14)");
    dirty_ = true;
    return false;
}

void UiApp::enterReadingMode() {
    state_ = STATE_WAITING_CARD;
    waitRemoveUid_ = "";
    emptyStreak_ = 0;
    rfHint_ = "";
    toastMsg_ = "";
    probePortC(true);
    lastProbeAttemptMs_ = millis();
    dirty_ = true;
    render();
}

void UiApp::pressBtnA() {
    touchActivity();
    if (state_ == STATE_IDLE) {
        enterReadingMode();
    }
}

void UiApp::pressBtnB() {
    touchActivity();
    if (state_ != STATE_SHOW_RESULT) {
        return;
    }

    bool overwrite = isDuplicate_;
    if (store_.enqueueSave(currentFilament_, overwrite)) {
        sync_.notifyNewPending();
        Serial.printf("[QUEUE] Enqueued %s (%s)\n",
                      currentFilament_.trayUuid.c_str(),
                      overwrite ? "overwrite" : "register");
        showToast(overwrite ? "已加入覆盖队列，后台同步中" : "已加入保存队列，后台同步中");
    } else {
        Serial.println("[QUEUE] Failed to enqueue item");
        showToast("本地保存失败");
    }

    waitRemoveUid_ = currentFilament_.uidHex;
    emptyStreak_ = 0;
    rfHint_ = "";
    state_ = STATE_WAITING_CARD;
    dirty_ = true;
}

void UiApp::pressBtnC() {
    touchActivity();
    if (state_ != STATE_SHOW_RESULT) {
        return;
    }

    Serial.printf("[QUEUE] Discarded %s\n", currentFilament_.trayUuid.c_str());
    waitRemoveUid_ = currentFilament_.uidHex;
    emptyStreak_ = 0;
    rfHint_ = "";
    showToast("已放弃保存");
    state_ = STATE_WAITING_CARD;
    dirty_ = true;
}

void UiApp::handleTouch(int x, int y) {
    // Capacitive touch circles below the display (y >= 240) are handled by M5.BtnA/B/C
    if (y >= 240) {
        return;
    }

    touchActivity();

    if (y >= 204) {
        if (x < 107) {
            pressBtnA();
        } else if (x < 214) {
            pressBtnB();
        } else {
            pressBtnC();
        }
    }
}

void UiApp::performAutoPowerOff() {
    Serial.println("[POWER] Idle 5min -> shutting down safely...");
    drawOverlay("5 分钟无操作", "正在保存数据并关机...");

    sync_.requestShutdown(4000);
    store_.end();

    WiFi.disconnect(true);
    WiFi.mode(WIFI_OFF);

    uart_.end();
    M5.Power.setExtOutput(false);
    M5.Display.setBrightness(0);
    M5.Display.sleep();
    delay(50);
    M5.Power.powerOff();
    delay(200);
    esp_deep_sleep_start();
}

void UiApp::printStatus() {
    const char* stStr = "IDLE";
    if (state_ == STATE_WAITING_CARD) stStr = "WAITING_CARD";
    else if (state_ == STATE_SHOW_RESULT) stStr = "SHOW_RESULT";

    uint32_t idleSec = (millis() - lastActivityMs_) / 1000;
    Serial.printf("[STATUS] State=%s | Idle=%lus | Bat=%d%% (%dmV) | Ext5V=%s | PN532=%s | WiFi=%s (%s) | Catalog=%u (ver=%s) | UuidCache=%u | Pending=%u | FreeHeap=%u | Sync=%s\n",
                  stStr,
                  static_cast<unsigned long>(idleSec),
                  static_cast<int>(M5.Power.getBatteryLevel()),
                  static_cast<int>(M5.Power.getBatteryVoltage()),
                  M5.Power.getExtOutput() ? "ON" : "OFF",
                  pn532_.isReady() ? pn532_.firmwareVersion().c_str() : "OFF/NOT_READY",
                  sync_.isWifiConnected() ? "CONNECTED" : "DISCONNECTED",
                  sync_.wifiStatusText().c_str(),
                  static_cast<unsigned>(store_.catalogCount()),
                  store_.catalogVersion().length() ? store_.catalogVersion().c_str() : "builtin",
                  static_cast<unsigned>(store_.uuidCacheCount()),
                  static_cast<unsigned>(store_.pendingCount()),
                  ESP.getFreeHeap(),
                  sync_.isBusy() ? "BUSY" : "IDLE");
}

void UiApp::update() {
    M5.update();

    if (M5.BtnA.wasClicked()) pressBtnA();
    if (M5.BtnB.wasClicked()) pressBtnB();
    if (M5.BtnC.wasClicked()) pressBtnC();

    auto t = M5.Touch.getDetail();
    if (t.wasClicked()) {
        handleTouch(t.x, t.y);
    }

    uint32_t now = millis();
    if (now - lastActivityMs_ >= kAutoPowerOffMs) {
        performAutoPowerOff();
        return;
    }

    if (toastMsg_.length() && static_cast<int32_t>(now - toastUntilMs_) >= 0) {
        toastMsg_ = "";
        dirty_ = true;
    }

    if (state_ == STATE_WAITING_CARD) {
        if (!uart_.isConnected() || !pn532_.isReady()) {
            if (now - lastProbeAttemptMs_ >= kReprobeIntervalMs) {
                lastProbeAttemptMs_ = now;
                probePortC(false);
            }
        } else if (now - lastPollMs_ >= kPollIntervalMs) {
            lastPollMs_ = now;
            uint8_t uid[7] = {};
            uint8_t uidLen = 0;
            uint16_t atqa = 0;
            uint8_t sak = 0;

            if (pn532_.inListPassiveTarget(uid, uidLen, atqa, sak, 450)) {
                emptyStreak_ = 0;
                String uidHex = bytesToHexStr(uid, uidLen);
                if (uidHex != waitRemoveUid_) {
                    waitRemoveUid_ = "";
                    rfHint_ = "";
                    toastMsg_ = "";
                    drawOverlay("正在读取耗材", uidHex.c_str());

                    FilamentInfo info;
                    sync_.setRfReadingPaused(true);
                    ReadStatus st = pn532_.readSelectedTarget(uid, uidLen, atqa, sak, info, nullptr);
                    sync_.setRfReadingPaused(false);
                    if (st == READ_OK && info.sourceType == "Bambu RFID" && info.coreBlocksComplete) {
                        store_.enrichFromCatalog(info);
                        isDuplicate_ = store_.findExistingUuid(info.trayUuid, dupSpoolCode_);
                        currentFilament_ = info;
                        touchActivity();

                        Serial.printf("[FILAMENT] %s (dup=%d %s)\n",
                                      filamentToJson(info).c_str(),
                                      isDuplicate_ ? 1 : 0,
                                      dupSpoolCode_.c_str());
                        state_ = STATE_SHOW_RESULT;
                        dirty_ = true;
                    } else if (st == READ_RF_ERROR ||
                               (st == READ_OK && info.sourceType == "Bambu RFID" && !info.coreBlocksComplete)) {
                        rfHint_ = "数据未读全，请贴紧天线中心";
                        dirty_ = true;
                    } else {
                        rfHint_ = "非拓竹耗材标签";
                        waitRemoveUid_ = uidHex;
                        dirty_ = true;
                    }
                }
            } else {
                if (emptyStreak_ < 255) {
                    ++emptyStreak_;
                }
                if (emptyStreak_ >= 3 && waitRemoveUid_.length()) {
                    waitRemoveUid_ = "";
                    dirty_ = true;
                }
                if (emptyStreak_ >= 4 && rfHint_.length()) {
                    rfHint_ = "";
                    dirty_ = true;
                }
            }
        }
    }

    size_t curPending = store_.pendingCount();
    String curWifi = sync_.wifiStatusText();
    if (curPending != lastTopPending_ || curWifi != lastTopWifi_ || (now - lastUiRefreshMs_ >= 4000)) {
        lastTopPending_ = curPending;
        lastTopWifi_ = curWifi;
        lastUiRefreshMs_ = now;
        dirty_ = true;
    }

    if (dirty_) {
        dirty_ = false;
        render();
    }
}

void UiApp::drawTopBar(LovyanGFX& g) {
    g.fillRect(0, 0, 320, 26, kColBar);
    g.drawFastHLine(0, 25, 320, 0x3186);

    g.setFont(&fonts::efontCN_16);
    g.setTextSize(1);

    bool wifiOk = sync_.isWifiConnected();
    String wifiTxt = sync_.wifiStatusText();
    uint16_t dotCol = wifiOk ? kColTextGreen : (wifiTxt == "连网中" ? kColTextYellow : kColMuted);
    g.fillCircle(12, 13, 5, dotCol);

    g.setTextColor(wifiOk ? TFT_WHITE : kColMuted, kColBar);
    g.setCursor(22, 5);
    g.print(wifiTxt);

    size_t pending = store_.pendingCount();
    if (pending > 0) {
        char pBuf[24];
        snprintf(pBuf, sizeof(pBuf), "待传:%u", static_cast<unsigned>(pending));
        int pw = g.textWidth(pBuf) + 14;
        int px = (320 - pw) / 2;
        g.fillRoundRect(px, 4, pw, 18, 4, kColYellow);
        g.setTextColor(TFT_BLACK, kColYellow);
        g.setCursor(px + 7, 5);
        g.print(pBuf);
    }

    int32_t lvl = M5.Power.getBatteryLevel();
    char batBuf[16];
    snprintf(batBuf, sizeof(batBuf), "%ld%%", static_cast<long>(lvl));
    int bw = g.textWidth(batBuf);
    g.setTextColor(lvl > 20 ? kColTextGreen : kColTextRed, kColBar);
    g.setCursor(312 - bw, 5);
    g.print(batBuf);
}

void UiApp::drawBottomBar(LovyanGFX& g) {
    g.fillRect(0, 204, 320, 36, kColBar);
    g.drawFastHLine(0, 204, 320, 0x3186);
    g.setFont(&fonts::efontCN_16);
    g.setTextSize(1);

    auto drawBtn = [&](int x, const char* txt, uint16_t bg) {
        g.fillRoundRect(x, 208, 100, 28, 6, bg);
        g.drawRoundRect(x, 208, 100, 28, 6, 0x5ACB);
        g.setTextColor(TFT_WHITE, bg);
        int tw = g.textWidth(txt);
        g.setCursor(x + (100 - tw) / 2, 214);
        g.print(txt);
    };

    if (state_ == STATE_IDLE) {
        drawBtn(4, "读取耗材", kColAccent);
    } else if (state_ == STATE_WAITING_CARD) {
        const char* hint = "将耗材标签贴近读卡器";
        g.setTextColor(kColMuted, kColBar);
        int hw = g.textWidth(hint);
        g.setCursor((320 - hw) / 2, 214);
        g.print(hint);
    } else if (state_ == STATE_SHOW_RESULT) {
        if (isDuplicate_) {
            drawBtn(110, "覆盖", kColYellow);
        } else {
            drawBtn(110, "保存", kColGreen);
        }
        drawBtn(216, "放弃", kColRed);
    }
}

void UiApp::drawIdlePage(LovyanGFX& g) {
    g.setFont(&fonts::efontCN_16);
    g.setTextSize(2);
    const char* title = "拓竹耗材读取器";
    int tw = g.textWidth(title);
    g.setTextColor(TFT_WHITE, kColBg);
    g.setCursor((320 - tw) / 2, 76);
    g.print(title);

    g.setTextSize(1);
    const char* sub = "Powered by Han";
    int sw = g.textWidth(sub);
    g.setTextColor(kColMuted, kColBg);
    g.setCursor((320 - sw) / 2, 126);
    g.print(sub);
}

void UiApp::drawWaitingPage(LovyanGFX& g) {
    g.setFont(&fonts::efontCN_16);
    g.setTextSize(1);

    bool readerOk = uart_.isConnected() && pn532_.isReady();
    if (!readerOk) {
        const char* t1 = "未检测到 Port C 读卡器";
        const char* t2 = "正在重新检测 (G13/G14)...";
        g.setTextColor(kColTextRed, kColBg);
        g.setCursor((320 - g.textWidth(t1)) / 2, 92);
        g.print(t1);
        g.setTextColor(kColMuted, kColBg);
        g.setCursor((320 - g.textWidth(t2)) / 2, 118);
        g.print(t2);
        return;
    }

    const char* mainMsg = waitRemoveUid_.length() ? "请移开上一卷耗材" : "等待读取耗材";
    const char* subMsg = waitRemoveUid_.length() ? "或贴近下一卷耗材读取" : "请将耗材 RFID 标签贴近天线";

    g.setTextSize(1);
    g.setTextColor(TFT_WHITE, kColBg);
    g.setCursor((320 - g.textWidth(mainMsg)) / 2, 86);
    g.print(mainMsg);

    g.setTextColor(kColMuted, kColBg);
    g.setCursor((320 - g.textWidth(subMsg)) / 2, 114);
    g.print(subMsg);

    if (rfHint_.length()) {
        g.setTextColor(kColTextYellow, kColBg);
        g.setCursor((320 - g.textWidth(rfHint_.c_str())) / 2, 152);
        g.print(rfHint_);
    } else if (toastMsg_.length()) {
        g.setTextColor(kColTextGreen, kColBg);
        g.setCursor((320 - g.textWidth(toastMsg_.c_str())) / 2, 152);
        g.print(toastMsg_);
    }
}

void UiApp::drawResultPage(LovyanGFX& g) {
    g.setFont(&fonts::efontCN_16);
    g.setTextSize(1);

    int cardY = 32;
    int cardH = 166;
    if (isDuplicate_) {
        g.fillRoundRect(8, 28, 304, 22, 4, kColYellow);
        char dupBuf[64];
        snprintf(dupBuf, sizeof(dupBuf), "已存在相同 UUID (%s)", dupSpoolCode_.c_str());
        g.setTextColor(TFT_BLACK, kColYellow);
        int dw = g.textWidth(dupBuf);
        g.setCursor((320 - dw) / 2, 31);
        g.print(dupBuf);
        cardY = 54;
        cardH = 146;
    }

    g.fillRoundRect(8, cardY, 304, cardH, 8, kColPanel);
    g.drawRoundRect(8, cardY, 304, cardH, 8, isDuplicate_ ? kColYellow : 0x4A69);

    // Left Color Swatch
    int swH = cardH - 34;
    uint16_t c1 = rgbaToRgb565(currentFilament_.colorRGBA1);
    if (currentFilament_.colorCount >= 2) {
        uint16_t c2 = rgbaToRgb565(currentFilament_.colorRGBA2);
        g.fillRect(16, cardY + 10, 40, swH, c1);
        g.fillRect(56, cardY + 10, 40, swH, c2);
        g.drawRect(16, cardY + 10, 80, swH, TFT_WHITE);
    } else {
        g.fillRoundRect(16, cardY + 10, 80, swH, 6, c1);
        g.drawRoundRect(16, cardY + 10, 80, swH, 6, TFT_WHITE);
    }

    g.setFont(&fonts::Font2);
    g.setTextColor(TFT_WHITE, kColPanel);
    g.setCursor(26, cardY + cardH - 20);
    g.print(formatRgbHex(currentFilament_.colorRGBA1));

    // Right Details
    g.setFont(&fonts::efontCN_16);
    int rx = 106;
    int ry = cardY + 10;

    char line[72];
    if (currentFilament_.filamentType.length() &&
        currentFilament_.detailedType != currentFilament_.filamentType) {
        snprintf(line, sizeof(line), "%s (%s)",
                 currentFilament_.detailedType.c_str(),
                 currentFilament_.filamentType.c_str());
    } else {
        snprintf(line, sizeof(line), "%s",
                 currentFilament_.detailedType.length()
                     ? currentFilament_.detailedType.c_str()
                     : currentFilament_.filamentType.c_str());
    }
    g.setTextColor(TFT_WHITE, kColPanel);
    g.setCursor(rx, ry);
    g.print(line);

    ry += 24;
    g.setTextColor(kColTextGreen, kColPanel);
    if (currentFilament_.colorName.length()) {
        snprintf(line, sizeof(line), "颜色: %s", currentFilament_.colorName.c_str());
    } else {
        snprintf(line, sizeof(line), "颜色: %s", formatRgbHex(currentFilament_.colorRGBA1).c_str());
    }
    g.setCursor(rx, ry);
    g.print(line);

    ry += 24;
    g.setTextColor(TFT_WHITE, kColPanel);
    snprintf(line, sizeof(line), "%s | %ug  %.2fmm",
             currentFilament_.materialId.length() ? currentFilament_.materialId.c_str() : "--",
             currentFilament_.spoolWeightG,
             currentFilament_.filamentDiameterMm > 0.1f ? currentFilament_.filamentDiameterMm : 1.75f);
    g.setCursor(rx, ry);
    g.print(line);

    ry += 24;
    g.setTextColor(kColMuted, kColPanel);
    if (currentFilament_.minHotendC > 0 || currentFilament_.dryingTempC > 0) {
        snprintf(line, sizeof(line), "喷嘴:%u-%u°C  烘:%u°C/%uh",
                 currentFilament_.minHotendC,
                 currentFilament_.maxHotendC,
                 currentFilament_.dryingTempC,
                 currentFilament_.dryingTimeH);
        g.setCursor(rx, ry);
        g.print(line);
        ry += 24;
    }

    const String& u = currentFilament_.trayUuid;
    if (u.length() >= 16) {
        snprintf(line, sizeof(line), "UUID: %s..%s",
                 u.substring(0, 8).c_str(),
                 u.substring(u.length() - 8).c_str());
    } else {
        snprintf(line, sizeof(line), "UUID: %s", u.c_str());
    }
    g.setTextColor(kColMuted, kColPanel);
    g.setCursor(rx, ry);
    g.print(line);
}

void UiApp::drawOverlay(const char* title, const char* subtitle) {
    M5.Display.fillRoundRect(24, 72, 272, 86, 10, kColPanel);
    M5.Display.drawRoundRect(24, 72, 272, 86, 10, kColAccent);
    M5.Display.setFont(&fonts::efontCN_16);
    M5.Display.setTextSize(1);
    M5.Display.setTextColor(TFT_WHITE, kColPanel);
    int tw = M5.Display.textWidth(title);
    M5.Display.setCursor(24 + (272 - tw) / 2, 88);
    M5.Display.print(title);

    M5.Display.setTextColor(kColTextYellow, kColPanel);
    String sub = subtitle ? String(subtitle) : String("");
    if (sub.length() > 30) sub = sub.substring(0, 29) + "..";
    int sw = M5.Display.textWidth(sub.c_str());
    M5.Display.setCursor(24 + (272 - sw) / 2, 120);
    M5.Display.print(sub);
}

void UiApp::render() {
    LovyanGFX& g = hasCanvas_ ? static_cast<LovyanGFX&>(canvas_) : static_cast<LovyanGFX&>(M5.Display);
    g.fillScreen(kColBg);
    drawTopBar(g);

    switch (state_) {
        case STATE_IDLE:
            drawIdlePage(g);
            break;
        case STATE_WAITING_CARD:
            drawWaitingPage(g);
            break;
        case STATE_SHOW_RESULT:
            drawResultPage(g);
            break;
    }

    drawBottomBar(g);

    if (hasCanvas_) {
        canvas_.pushSprite(0, 0);
    }
}
