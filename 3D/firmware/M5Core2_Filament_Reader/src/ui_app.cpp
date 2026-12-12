#include "ui_app.h"

#include <Adafruit_NeoPixel.h>
#include <stdio.h>

namespace {

constexpr uint8_t kNeoPixelPin = 25;
constexpr uint16_t kNeoPixelCount = 10;
Adafruit_NeoPixel gStrip(kNeoPixelCount, kNeoPixelPin, NEO_GRB + NEO_KHZ800);

constexpr uint16_t kColBg = 0x10A2;       // Dark slate
constexpr uint16_t kColPanel = 0x18E3;    // Card background
constexpr uint16_t kColBar = 0x0841;      // Top/bottom bar
constexpr uint16_t kColAccent = 0x051D;   // Cyan-blue
constexpr uint16_t kColGreen = 0x2668;
constexpr uint16_t kColYellow = 0xFE60;
constexpr uint16_t kColRed = 0xE1C6;
constexpr uint16_t kColMuted = 0x9CD3;

uint16_t rgbaToRgb565(uint32_t rgba) {
    uint8_t r = (rgba >> 24) & 0xFF;
    uint8_t g = (rgba >> 16) & 0xFF;
    uint8_t b = (rgba >> 8) & 0xFF;
    return M5.Display.color565(r, g, b);
}

bool hitRect(int x, int y, int rx, int ry, int rw, int rh) {
    return x >= rx && x < (rx + rw) && y >= ry && y < (ry + rh);
}

struct PortCPinPair {
    int rxPin;
    int txPin;
    const char* label;
};

}  // namespace

UiApp::UiApp(UartTransport& uart, Pn532Hsu& pn532)
    : uart_(uart), pn532_(pn532), canvas_(&M5.Display) {}

void UiApp::begin() {
    gStrip.begin();
    gStrip.setBrightness(35);
    setLedSolid(0, 20, 60);

    canvas_.setPsram(true);
    canvas_.setColorDepth(16);
    hasCanvas_ = canvas_.createSprite(320, 240);
    if (!hasCanvas_) {
        canvas_.setColorDepth(8);
        hasCanvas_ = canvas_.createSprite(320, 240);
    }

    appendLog("系统就绪 (纯 Port C 有线模式)");
    dirty_ = true;
    render();
}

void UiApp::appendLog(const String& msg) {
    char ts[16];
    snprintf(ts, sizeof(ts), "%05lu ", static_cast<unsigned long>(millis() / 1000));
    String line = String(ts) + msg;
    logs_.push_back(line);
    if (logs_.size() > 14) {
        logs_.erase(logs_.begin());
    }
    if (page_ == PAGE_LOG) {
        dirty_ = true;
    }
}

void UiApp::setLedSolid(uint8_t r, uint8_t g, uint8_t b) {
    for (uint16_t i = 0; i < kNeoPixelCount; ++i) {
        gStrip.setPixelColor(i, gStrip.Color(r, g, b));
    }
    gStrip.show();
}

void UiApp::setLedFilament(const FilamentInfo& info) {
    uint8_t r1 = (info.colorRGBA1 >> 24) & 0xFF;
    uint8_t g1 = (info.colorRGBA1 >> 16) & 0xFF;
    uint8_t b1 = (info.colorRGBA1 >> 8) & 0xFF;
    if (info.colorCount >= 2) {
        uint8_t r2 = (info.colorRGBA2 >> 24) & 0xFF;
        uint8_t g2 = (info.colorRGBA2 >> 16) & 0xFF;
        uint8_t b2 = (info.colorRGBA2 >> 8) & 0xFF;
        for (uint16_t i = 0; i < kNeoPixelCount; ++i) {
            if (i < kNeoPixelCount / 2) {
                gStrip.setPixelColor(i, gStrip.Color(r1, g1, b1));
            } else {
                gStrip.setPixelColor(i, gStrip.Color(r2, g2, b2));
            }
        }
        gStrip.show();
    } else {
        setLedSolid(r1, g1, b1);
    }
    ledSuccessUntilMs_ = millis() + 8000;
}

void UiApp::updateLedIdleOrPulse() {
    uint32_t now = millis();
    if (now - lastLedTickMs_ < 120) return;
    lastLedTickMs_ = now;

    if (ledSuccessUntilMs_ != 0 && static_cast<int32_t>(now - ledSuccessUntilMs_) < 0) {
        return;
    }

    if (hasFilament_) {
        uint8_t r = ((currentFilament_.colorRGBA1 >> 24) & 0xFF) / 3;
        uint8_t g = ((currentFilament_.colorRGBA1 >> 16) & 0xFF) / 3;
        uint8_t b = ((currentFilament_.colorRGBA1 >> 8) & 0xFF) / 3;
        setLedSolid(r, g, b);
    } else if (uart_.isConnected() && pn532_.isReady()) {
        uint8_t phase = static_cast<uint8_t>((now / 60) % 64);
        uint8_t level = phase < 32 ? phase : (63 - phase);
        setLedSolid(0, static_cast<uint8_t>(10 + level), static_cast<uint8_t>(25 + level * 2));
    } else {
        setLedSolid(40, 10, 10);
    }
}

void UiApp::applyFilamentResult(const FilamentInfo& info, bool playSound) {
    currentFilament_ = info;
    hasFilament_ = true;
    if (info.sourceType == "Bambu RFID" && info.trayUuid.isEmpty()) {
        statusHint_ = "UUID(块9)未读全，可重读";
    } else {
        statusHint_ = "";
    }

    for (size_t i = 0; i < history_.size(); ++i) {
        if (history_[i].uidHex == info.uidHex && history_[i].sourceType == info.sourceType) {
            history_.erase(history_.begin() + i);
            break;
        }
    }
    history_.insert(history_.begin(), info);
    if (history_.size() > 8) {
        history_.resize(8);
    }

    setLedFilament(info);
    if (playSound) {
        M5.Speaker.tone(1800, 60);
    }

    Serial.print("[FILAMENT] ");
    Serial.println(filamentToJson(info));
    dirty_ = true;
}

bool UiApp::probePortC(bool showOverlay) {
    if (!M5.Power.getExtOutput()) {
        M5.Power.setExtOutput(true);
        delay(180);
    }

    pn532_.invalidate();
    if (showOverlay) {
        drawOverlay("连接 Port C 读卡器", "正在握手 PN532...");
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
            appendLog(String("Port C 就绪: ") + pn532_.firmwareVersion() +
                      " (RX=G" + String(c.rxPin) + ",TX=G" + String(c.txPin) + ")");
            lastPolledUid_ = "";
            emptyPollStreak_ = 0;
            statusHint_ = "就绪，请将耗材贴近天线";
            setLedSolid(0, 140, 40);
            ledSuccessUntilMs_ = millis() + 1500;
            if (showOverlay) {
                M5.Speaker.tone(2000, 60);
            }
            dirty_ = true;
            render();
            return true;
        }
    }

    uart_.end();
    Serial.println("[PORTC] PN532 not detected on Port C (G13/G14)");
    appendLog("未检测到 Port C 读卡器 (G13/G14)");
    statusHint_ = "未检测到 Port C 读卡器";
    setLedSolid(160, 0, 0);
    if (showOverlay) {
        M5.Speaker.tone(400, 120);
    }
    dirty_ = true;
    render();
    return false;
}

void UiApp::triggerDemoFilament() {
    FilamentInfo demo;
    if (buildDemoFilament(demoIndex_, demo)) {
        demoIndex_ = (demoIndex_ + 1) % 3;
        appendLog(String("模拟读取: ") + demo.detailedType + " (" + formatRgbHex(demo.colorRGBA1) + ")");
        page_ = PAGE_MAIN;
        applyFilamentResult(demo, true);
        render();
    }
}

void UiApp::triggerManualRead() {
    if (!uart_.isConnected() || !pn532_.isReady()) {
        if (!probePortC(true)) {
            statusHint_ = "未连接 Port C 读卡器";
            dirty_ = true;
            render();
            return;
        }
    }

    drawOverlay("正在读取标签", "请保持耗材贴紧 PN532...");
    FilamentInfo info;
    ReadStatus st = pn532_.readFilament(info, nullptr);

    if (st == READ_OK) {
        lastPolledUid_ = info.uidHex;
        emptyPollStreak_ = 0;
        page_ = PAGE_MAIN;
        applyFilamentResult(info, true);
    } else if (st == READ_NO_CARD) {
        lastPolledUid_ = "";
        statusHint_ = "未检测到标签";
        M5.Speaker.tone(600, 60);
    } else if (st == READ_RF_ERROR) {
        lastPolledUid_ = "";
        statusHint_ = "信号弱/读取中断，请贴紧天线中心重读";
        M5.Speaker.tone(500, 80);
    } else {
        pn532_.invalidate();
        statusHint_ = "读取失败，请检查 Port C 接线";
        setLedSolid(160, 0, 0);
        M5.Speaker.tone(350, 120);
    }
    dirty_ = true;
    render();
}

void UiApp::printStatus() {
    Serial.printf("[STATUS] Bat=%d%% (%d mV) | Heap=%u | PSRAM=%u | Ext5V=%s | PortC=%s (RX=G%d,TX=G%d) | PN532=%s\n",
                  static_cast<int>(M5.Power.getBatteryLevel()),
                  static_cast<int>(M5.Power.getBatteryVoltage()),
                  ESP.getFreeHeap(),
                  ESP.getFreePsram(),
                  M5.Power.getExtOutput() ? "ON" : "OFF",
                  uart_.isConnected() ? uart_.label() : "DISCONNECTED",
                  uart_.rxPin(),
                  uart_.txPin(),
                  pn532_.isReady() ? pn532_.firmwareVersion().c_str() : "NOT_READY");
}

void UiApp::handleBtnA() {
    if (page_ == PAGE_MAIN) {
        probePortC(true);
    } else {
        page_ = PAGE_MAIN;
        dirty_ = true;
    }
}

void UiApp::handleBtnB() {
    triggerManualRead();
}

void UiApp::handleBtnC() {
    if (page_ == PAGE_MAIN) {
        page_ = PAGE_HISTORY;
    } else if (page_ == PAGE_HISTORY) {
        page_ = PAGE_LOG;
    } else {
        page_ = PAGE_MAIN;
    }
    dirty_ = true;
}

void UiApp::handleTouch(int x, int y) {
    // Capacitive touch circles below the display (y >= 240) are handled by M5.BtnA/B/C
    if (y >= 240) {
        return;
    }

    if (y >= 204) {
        if (x < 107) {
            handleBtnA();
        } else if (x < 214) {
            handleBtnB();
        } else {
            handleBtnC();
        }
        return;
    }

    if (page_ == PAGE_MAIN) {
        if (hasFilament_) {
            if (hitRect(x, y, 240, 176, 74, 25)) {
                triggerManualRead();
                return;
            }
        } else {
            if (hitRect(x, y, 20, 90, 280, 38)) {
                triggerManualRead();
                return;
            }
            if (hitRect(x, y, 20, 138, 280, 38)) {
                probePortC(true);
                return;
            }
        }
        return;
    }

    if (page_ == PAGE_HISTORY) {
        if (y >= 32 && y < 200) {
            int row = (y - 32) / 21;
            if (row >= 0 && row < static_cast<int>(history_.size())) {
                currentFilament_ = history_[row];
                hasFilament_ = true;
                setLedFilament(currentFilament_);
                page_ = PAGE_MAIN;
                dirty_ = true;
            }
        }
    }
}

void UiApp::update() {
    M5.update();

    if (M5.BtnA.wasClicked()) handleBtnA();
    if (M5.BtnB.wasClicked()) handleBtnB();
    if (M5.BtnC.wasClicked()) handleBtnC();

    auto t = M5.Touch.getDetail();
    if (t.wasClicked()) {
        handleTouch(t.x, t.y);
    }

    uint32_t now = millis();

    // Auto-poll Port C PN532 on main page when connected & ready
    if (page_ == PAGE_MAIN && uart_.isConnected() && pn532_.isReady() &&
        (now - lastPollMs_ >= 1000)) {
        lastPollMs_ = now;
        uint8_t uid[7] = {};
        uint8_t uidLen = 0;
        uint16_t atqa = 0;
        uint8_t sak = 0;
        if (pn532_.inListPassiveTarget(uid, uidLen, atqa, sak, 450)) {
            emptyPollStreak_ = 0;
            String uidHex = bytesToHexStr(uid, uidLen);
            if (uidHex != lastPolledUid_) {
                drawOverlay("正在读取耗材", uidHex.c_str());
                FilamentInfo info;
                ReadStatus st = pn532_.readSelectedTarget(uid, uidLen, atqa, sak, info, nullptr);
                if (st == READ_OK) {
                    lastPolledUid_ = uidHex;
                    applyFilamentResult(info, true);
                } else if (st == READ_RF_ERROR) {
                    statusHint_ = "标签信号弱，请贴紧 PN532 天线中心";
                    lastPolledUid_ = "";
                }
                dirty_ = true;
            }
        } else {
            if (emptyPollStreak_ < 255) {
                ++emptyPollStreak_;
            }
            if (emptyPollStreak_ >= 2) {
                lastPolledUid_ = "";
            }
        }
    }

    if (now - lastUiRefreshMs_ >= 4000) {
        lastUiRefreshMs_ = now;
        dirty_ = true;
    }

    updateLedIdleOrPulse();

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

    bool ready = uart_.isConnected() && pn532_.isReady();
    uint16_t dotCol = ready ? kColGreen : kColRed;
    g.fillCircle(12, 13, 5, dotCol);

    g.setTextColor(TFT_WHITE, kColBar);
    g.setCursor(22, 5);
    g.print(ready ? "Port C" : "未连接");

    uint16_t badgeCol = ready ? kColGreen : kColRed;
    g.fillRoundRect(92, 4, 114, 18, 4, badgeCol);
    g.setTextColor(ready ? TFT_BLACK : TFT_WHITE, badgeCol);
    g.setCursor(98, 5);
    g.print(ready ? pn532_.firmwareVersion() : "PN532 未就绪");

    int32_t lvl = M5.Power.getBatteryLevel();
    int32_t mv = M5.Power.getBatteryVoltage();
    char batBuf[20];
    snprintf(batBuf, sizeof(batBuf), "%ld%% %.1fV", static_cast<long>(lvl), mv / 1000.0f);
    g.setTextColor(lvl > 20 ? kColGreen : kColRed, kColBar);
    g.setCursor(234, 5);
    g.print(batBuf);
}

void UiApp::drawBottomBar(LovyanGFX& g) {
    g.fillRect(0, 204, 320, 36, kColBar);
    g.drawFastHLine(0, 204, 320, 0x3186);
    g.setFont(&fonts::efontCN_16);
    g.setTextSize(1);

    const char* lblA = (page_ == PAGE_MAIN) ? "重连读卡" : "返回主页";
    const char* lblB = "立即读卡";
    const char* lblC = (page_ == PAGE_HISTORY) ? "系统日志" : (page_ == PAGE_LOG ? "返回主页" : "历史记录");

    auto drawBtn = [&](int x, const char* txt, uint16_t bg) {
        g.fillRoundRect(x, 208, 100, 28, 6, bg);
        g.drawRoundRect(x, 208, 100, 28, 6, 0x5ACB);
        g.setTextColor(TFT_WHITE, bg);
        int tw = g.textWidth(txt);
        g.setCursor(x + (100 - tw) / 2, 214);
        g.print(txt);
    };

    drawBtn(4, lblA, page_ == PAGE_MAIN ? kColPanel : kColAccent);
    drawBtn(110, lblB, (uart_.isConnected() && pn532_.isReady()) ? 0x1B6E : kColPanel);
    drawBtn(216, lblC, (page_ == PAGE_HISTORY || page_ == PAGE_LOG) ? kColAccent : kColPanel);
}

void UiApp::drawMainPage(LovyanGFX& g) {
    if (!hasFilament_) {
        g.setFont(&fonts::efontCN_16);
        g.setTextColor(TFT_WHITE, kColBg);
        g.setCursor(20, 36);
        g.print("M5Core2 Port C 耗材读卡器");

        bool ready = uart_.isConnected() && pn532_.isReady();
        g.setTextColor(ready ? kColGreen : kColYellow, kColBg);
        g.setCursor(20, 60);
        if (ready) {
            char statusLine[56];
            snprintf(statusLine, sizeof(statusLine), "Port C (RX=G%d/TX=G%d) · %s 就绪",
                     uart_.rxPin(), uart_.txPin(), pn532_.firmwareVersion().c_str());
            g.print(statusLine);
        } else {
            g.print("未检测到 Port C PN532 (请检查蓝口接线)");
        }

        auto drawAction = [&](int y, int h, const char* title, uint16_t bg) {
            g.fillRoundRect(20, y, 280, h, 8, bg);
            g.drawRoundRect(20, y, 280, h, 8, 0x7BEF);
            g.setTextColor(TFT_WHITE, bg);
            int tw = g.textWidth(title);
            g.setCursor(20 + (280 - tw) / 2, y + (h - 16) / 2);
            g.print(title);
        };

        drawAction(90, 38, "立即读卡", kColAccent);
        drawAction(138, 38, "重新检测 Port C", kColPanel);

        g.setTextColor(kColMuted, kColBg);
        g.setCursor(20, 182);
        g.print(statusHint_.length() ? statusHint_.c_str() : "提示: 将耗材 RFID 标签贴近读卡板");
        return;
    }

    // Left Color Swatch Box
    uint16_t c1 = rgbaToRgb565(currentFilament_.colorRGBA1);
    g.fillRoundRect(8, 32, 92, 114, 8, kColPanel);
    g.drawRoundRect(8, 32, 92, 114, 8, 0x5ACB);
    if (currentFilament_.colorCount >= 2) {
        uint16_t c2 = rgbaToRgb565(currentFilament_.colorRGBA2);
        g.fillRect(14, 38, 40, 82, c1);
        g.fillRect(54, 38, 40, 82, c2);
        g.drawRect(14, 38, 80, 82, TFT_WHITE);
    } else {
        g.fillRoundRect(14, 38, 80, 82, 5, c1);
        g.drawRoundRect(14, 38, 80, 82, 5, TFT_WHITE);
    }

    g.setFont(&fonts::Font2);
    g.setTextColor(TFT_WHITE, kColPanel);
    String hex1 = formatRgbHex(currentFilament_.colorRGBA1);
    g.setCursor(22, 125);
    g.print(hex1);

    // Source tag badge under swatch
    g.fillRoundRect(8, 150, 92, 22, 5, kColPanel);
    g.setFont(&fonts::efontCN_16);
    g.setTextColor(kColAccent, kColPanel);
    String src = currentFilament_.sourceType;
    if (src.length() > 11) src = src.substring(0, 11);
    g.setCursor(14, 153);
    g.print(src);

    // Right Detail Panel
    g.fillRoundRect(106, 32, 208, 140, 8, kColPanel);
    g.drawRoundRect(106, 32, 208, 140, 8, 0x4A69);

    g.setFont(&fonts::efontCN_16);
    g.setTextColor(TFT_WHITE, kColPanel);
    g.setCursor(114, 38);
    g.print(currentFilament_.detailedType);

    char line[64];
    g.setTextColor(kColYellow, kColPanel);
    if (currentFilament_.variantId.length()) {
        snprintf(line, sizeof(line), "%s | %s %s",
                 currentFilament_.filamentType.c_str(),
                 currentFilament_.materialId.length() ? currentFilament_.materialId.c_str() : "--",
                 currentFilament_.variantId.c_str());
    } else {
        snprintf(line, sizeof(line), "%s | %s",
                 currentFilament_.filamentType.c_str(),
                 currentFilament_.materialId.length() ? currentFilament_.materialId.c_str() : "--");
    }
    g.setCursor(114, 58);
    g.print(line);

    g.setTextColor(TFT_WHITE, kColPanel);
    if (currentFilament_.spoolWeightG > 0 || currentFilament_.filamentLengthM > 0) {
        snprintf(line, sizeof(line), "净重:%ug | 线长:%um",
                 currentFilament_.spoolWeightG, currentFilament_.filamentLengthM);
    } else {
        snprintf(line, sizeof(line), "UID: %s", currentFilament_.uidHex.c_str());
    }
    g.setCursor(114, 78);
    g.print(line);

    if (currentFilament_.minHotendC > 0 || currentFilament_.maxHotendC > 0) {
        snprintf(line, sizeof(line), "喷嘴:%u-%u°C  热床:%u°C",
                 currentFilament_.minHotendC,
                 currentFilament_.maxHotendC,
                 currentFilament_.bedTempC);
        g.setCursor(114, 98);
        g.print(line);
    } else if (currentFilament_.extraNote.length()) {
        String note = currentFilament_.extraNote;
        if (note.length() > 24) note = note.substring(0, 23) + "..";
        g.setCursor(114, 98);
        g.print(note);
    }

    if (currentFilament_.dryingTempC > 0 || currentFilament_.filamentDiameterMm > 0.1f) {
        if (currentFilament_.dryingTempC > 0) {
            snprintf(line, sizeof(line), "烘干:%u°C %uh | %.2fmm",
                     currentFilament_.dryingTempC,
                     currentFilament_.dryingTimeH,
                     currentFilament_.filamentDiameterMm > 0.1f ? currentFilament_.filamentDiameterMm : 1.75f);
        } else {
            snprintf(line, sizeof(line), "线径: %.2fmm | UID:%s",
                     currentFilament_.filamentDiameterMm,
                     currentFilament_.uidHex.c_str());
        }
        g.setCursor(114, 118);
        g.print(line);
    }

    g.setTextColor(kColMuted, kColPanel);
    if (currentFilament_.trayUuid.length() >= 16) {
        const String& u = currentFilament_.trayUuid;
        snprintf(line, sizeof(line), "UUID:%s..%s",
                 u.substring(0, 8).c_str(),
                 u.substring(u.length() - 8).c_str());
    } else if (currentFilament_.productionDate.length()) {
        snprintf(line, sizeof(line), "%s | %s",
                 currentFilament_.productionDate.substring(0, 10).c_str(),
                 currentFilament_.uidHex.c_str());
    } else {
        snprintf(line, sizeof(line), "UID: %s", currentFilament_.uidHex.c_str());
    }
    g.setCursor(114, 142);
    g.print(line);

    // Action / Poll bar (y=176..201)
    g.setFont(&fonts::efontCN_16);
    g.setTextColor(kColMuted, kColBg);
    g.setCursor(10, 180);
    if (statusHint_.length()) {
        g.print(statusHint_);
    } else if (uart_.isConnected() && pn532_.isReady()) {
        g.print("自动轮询中，放上耗材即可读取");
    } else {
        g.print("Port C 未就绪，点左侧重连");
    }

    g.fillRoundRect(240, 176, 74, 24, 5, kColAccent);
    g.setTextColor(TFT_WHITE, kColAccent);
    g.setCursor(260, 180);
    g.print("重读");
}

void UiApp::drawHistoryPage(LovyanGFX& g) {
    g.setFont(&fonts::efontCN_16);
    if (history_.empty()) {
        g.setTextColor(kColMuted, kColBg);
        g.setCursor(66, 108);
        g.print("暂无刷卡历史记录");
        return;
    }

    for (size_t i = 0; i < history_.size() && i < 8; ++i) {
        int ry = 32 + static_cast<int>(i) * 21;
        const FilamentInfo& item = history_[i];
        g.fillRoundRect(8, ry, 304, 19, 4, kColPanel);
        g.fillRoundRect(12, ry + 3, 14, 13, 3, rgbaToRgb565(item.colorRGBA1));
        g.drawRoundRect(12, ry + 3, 14, 13, 3, TFT_WHITE);

        g.setTextColor(TFT_WHITE, kColPanel);
        String name = item.detailedType.length() ? item.detailedType : item.filamentType;
        if (name.length() > 14) name = name.substring(0, 13) + "..";
        g.setCursor(32, ry + 2);
        g.print(name);

        char meta[28];
        if (item.spoolWeightG > 0) {
            snprintf(meta, sizeof(meta), "%ug  %s", item.spoolWeightG, item.uidHex.c_str());
        } else {
            snprintf(meta, sizeof(meta), "%s", item.uidHex.c_str());
        }
        g.setTextColor(kColMuted, kColPanel);
        g.setCursor(184, ry + 2);
        g.print(meta);
    }
}

void UiApp::drawLogPage(LovyanGFX& g) {
    g.setFont(&fonts::efontCN_16);
    g.setTextColor(kColAccent, kColBg);
    g.setCursor(8, 28);
    g.print("Port C 读卡调试日志:");

    int start = 0;
    if (logs_.size() > 10) {
        start = static_cast<int>(logs_.size()) - 10;
    }
    int y = 46;
    for (int i = start; i < static_cast<int>(logs_.size()); ++i) {
        String s = logs_[i];
        if (s.length() > 38) s = s.substring(0, 37) + "..";
        g.setTextColor(TFT_WHITE, kColBg);
        g.setCursor(8, y);
        g.print(s);
        y += 15;
    }
}

void UiApp::drawOverlay(const char* title, const char* subtitle) {
    M5.Display.fillRoundRect(24, 72, 272, 86, 10, 0x18E3);
    M5.Display.drawRoundRect(24, 72, 272, 86, 10, kColAccent);
    M5.Display.setFont(&fonts::efontCN_16);
    M5.Display.setTextColor(TFT_WHITE, 0x18E3);
    int tw = M5.Display.textWidth(title);
    M5.Display.setCursor(24 + (272 - tw) / 2, 88);
    M5.Display.print(title);

    M5.Display.setTextColor(kColYellow, 0x18E3);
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

    switch (page_) {
        case PAGE_MAIN:
            drawMainPage(g);
            break;
        case PAGE_HISTORY:
            drawHistoryPage(g);
            break;
        case PAGE_LOG:
            drawLogPage(g);
            break;
    }

    drawBottomBar(g);

    if (hasCanvas_) {
        canvas_.pushSprite(0, 0);
    }
}
