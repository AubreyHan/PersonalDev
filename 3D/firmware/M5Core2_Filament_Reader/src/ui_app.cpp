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

}  // namespace

UiApp::UiApp(BtTransport& bt, Pn532Hsu& pn532)
    : bt_(bt), pn532_(pn532), canvas_(&M5.Display) {}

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

    appendLog("系统就绪 (已禁用 Grove 5V 外供)");
    if (bt_.hasSavedDevice()) {
        BtDeviceItem saved = bt_.getSavedDevice();
        appendLog(String("上次设备: ") + saved.name + " [" +
                  (saved.mode == BT_BLE ? "BLE" : "SPP") + "]");
    }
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
        // Keep subtle tint of current filament
        uint8_t r = ((currentFilament_.colorRGBA1 >> 24) & 0xFF) / 3;
        uint8_t g = ((currentFilament_.colorRGBA1 >> 16) & 0xFF) / 3;
        uint8_t b = ((currentFilament_.colorRGBA1 >> 8) & 0xFF) / 3;
        setLedSolid(r, g, b);
    } else if (bt_.isConnected()) {
        // Gentle cyan breathing when waiting for card
        uint8_t phase = static_cast<uint8_t>((now / 60) % 64);
        uint8_t level = phase < 32 ? phase : (63 - phase);
        setLedSolid(0, static_cast<uint8_t>(10 + level), static_cast<uint8_t>(25 + level * 2));
    } else {
        setLedSolid(0, 12, 36);
    }
}

void UiApp::applyFilamentResult(const FilamentInfo& info, bool playSound) {
    currentFilament_ = info;
    hasFilament_ = true;
    statusHint_ = "";

    // Update history (dedup consecutive identical UID, max 8)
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

void UiApp::triggerScan(ScanMode mode) {
    scanMode_ = mode;
    page_ = PAGE_BT_SCAN;
    selectedIdx_ = -1;
    btPageOffset_ = 0;

    setLedSolid(0, 90, 120);
    drawOverlay("扫描蓝牙设备", mode == SCAN_BLE ? "正在搜索 BLE..." :
                                  (mode == SCAN_SPP ? "正在搜索经典 SPP..." : "正在扫描 BLE + SPP..."));

    bt_.scanDevices(mode, scanResults_, [this](const char* msg) {
        drawOverlay("扫描蓝牙设备", msg);
    });

    char buf[48];
    snprintf(buf, sizeof(buf), "扫描完成: 发现 %u 个设备", static_cast<unsigned>(scanResults_.size()));
    appendLog(buf);
    dirty_ = true;
    render();
}

bool UiApp::connectScanIndex(size_t index) {
    if (index >= scanResults_.size()) return false;
    selectedIdx_ = static_cast<int>(index);
    const BtDeviceItem dev = scanResults_[index];
    const char* pin = useAltPin_ ? "0000" : "1234";

    setLedSolid(80, 50, 0);
    drawOverlay("连接配对中", dev.name.length() ? dev.name.c_str() : dev.address.c_str());

    pn532_.invalidate();
    bool ok = bt_.connectDevice(dev, pin, [this](const char* msg) {
        drawOverlay("连接配对中", msg);
    });

    if (!ok) {
        setLedSolid(160, 0, 0);
        M5.Speaker.tone(400, 120);
        appendLog(String("连接失败: ") + dev.address);
        drawOverlay("连接失败", "请确认设备已开机且在附近");
        delay(900);
        dirty_ = true;
        render();
        return false;
    }

    drawOverlay("PN532 握手初始化", bt_.activeServiceSummary().c_str());
    bool pOk = pn532_.wakeupAndInit();
    if (pOk) {
        M5.Speaker.tone(2000, 80);
        setLedSolid(0, 140, 40);
        appendLog(String("就绪: ") + bt_.connectedName() + " / " + pn532_.firmwareVersion());
        page_ = PAGE_MAIN;
        lastPolledUid_ = "";
        statusHint_ = "已连接，请刷耗材标签";
    } else {
        M5.Speaker.tone(900, 90);
        setLedSolid(150, 90, 0);
        appendLog("蓝牙已连，但 PN532 握手未响应 (可在日志看 UUID)");
        statusHint_ = "蓝牙已连，PN532 待握手";
        page_ = PAGE_MAIN;
    }
    dirty_ = true;
    render();
    return true;
}

bool UiApp::connectSavedDevice() {
    if (!bt_.hasSavedDevice()) return false;
    BtDeviceItem dev = bt_.getSavedDevice();
    setLedSolid(80, 50, 0);
    drawOverlay("回连上次设备", dev.name.length() ? dev.name.c_str() : dev.address.c_str());
    pn532_.invalidate();

    if (!bt_.connectSaved([this](const char* msg) { drawOverlay("回连上次设备", msg); })) {
        setLedSolid(160, 0, 0);
        M5.Speaker.tone(400, 120);
        appendLog("回连失败");
        drawOverlay("回连失败", "设备未开机或不在范围内");
        delay(800);
        dirty_ = true;
        render();
        return false;
    }

    drawOverlay("PN532 握手初始化", bt_.activeServiceSummary().c_str());
    if (pn532_.wakeupAndInit()) {
        M5.Speaker.tone(2000, 80);
        appendLog(String("回连就绪: ") + pn532_.firmwareVersion());
        statusHint_ = "已连接，请刷耗材标签";
    } else {
        M5.Speaker.tone(900, 90);
        appendLog("回连蓝牙成功，PN532 未响应");
        statusHint_ = "蓝牙已连，PN532 待握手";
    }
    page_ = PAGE_MAIN;
    lastPolledUid_ = "";
    dirty_ = true;
    render();
    return true;
}

void UiApp::disconnectBt() {
    pn532_.invalidate();
    bt_.disconnect();
    lastPolledUid_ = "";
    statusHint_ = "已断开蓝牙";
    appendLog("蓝牙已断开");
    dirty_ = true;
    render();
}

void UiApp::triggerManualRead() {
    if (!bt_.isConnected()) {
        triggerDemoFilament();
        return;
    }

    drawOverlay("正在读取标签", "请将耗材标签贴近 PCR532...");
    FilamentInfo info;
    ReadStatus st = pn532_.readFilament(info, [this](const char* msg) {
        drawOverlay("正在读取标签", msg);
    });

    if (st == READ_OK) {
        lastPolledUid_ = info.uidHex;
        page_ = PAGE_MAIN;
        applyFilamentResult(info, true);
    } else if (st == READ_NO_CARD) {
        statusHint_ = "未检测到标签";
        M5.Speaker.tone(600, 60);
    } else {
        statusHint_ = "通信异常，请重连或重试";
        setLedSolid(160, 0, 0);
        M5.Speaker.tone(350, 120);
    }
    dirty_ = true;
    render();
}

void UiApp::printStatus() {
    Serial.printf("[STATUS] Bat=%d%% (%d mV) | Heap=%u | PSRAM=%u | BT=%s (%s) | PN532=%s\n",
                  M5.Power.getBatteryLevel(),
                  M5.Power.getBatteryVoltage(),
                  ESP.getFreeHeap(),
                  ESP.getFreePsram(),
                  bt_.isConnected() ? bt_.connectedName().c_str() : "DISCONNECTED",
                  bt_.isConnected() ? bt_.activeServiceSummary().c_str() : "-",
                  pn532_.isReady() ? pn532_.firmwareVersion().c_str() : "NOT_READY");
    if (bt_.hasSavedDevice()) {
        BtDeviceItem saved = bt_.getSavedDevice();
        Serial.printf("[STATUS] Saved NVS: [%s] %s (%s)\n",
                      saved.mode == BT_BLE ? "BLE" : "SPP",
                      saved.name.c_str(),
                      saved.address.c_str());
    }
}

void UiApp::handleBtnA() {
    if (page_ == PAGE_BT_SCAN) {
        page_ = PAGE_MAIN;
    } else {
        page_ = PAGE_BT_SCAN;
    }
    dirty_ = true;
}

void UiApp::handleBtnB() {
    if (bt_.isConnected()) {
        triggerManualRead();
    } else {
        triggerDemoFilament();
    }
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
    // Persistent bottom bar (on-screen area matching BtnA/B/C)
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
            if (bt_.isConnected() && hitRect(x, y, 240, 176, 74, 25)) {
                triggerManualRead();
                return;
            }
            if (!bt_.isConnected() && hitRect(x, y, 214, 176, 100, 25)) {
                triggerDemoFilament();
                return;
            }
        } else {
            if (hitRect(x, y, 20, 66, 280, 38)) {
                triggerScan(SCAN_ALL);
                return;
            }
            if (hitRect(x, y, 20, 112, 280, 38)) {
                triggerDemoFilament();
                return;
            }
            if (bt_.hasSavedDevice() && hitRect(x, y, 20, 158, 280, 36)) {
                connectSavedDevice();
                return;
            }
        }
        return;
    }

    if (page_ == PAGE_BT_SCAN) {
        // Control row y=29..54
        if (hitRect(x, y, 6, 29, 46, 25)) {
            scanMode_ = SCAN_ALL;
            dirty_ = true;
            return;
        }
        if (hitRect(x, y, 56, 29, 46, 25)) {
            scanMode_ = SCAN_BLE;
            dirty_ = true;
            return;
        }
        if (hitRect(x, y, 106, 29, 46, 25)) {
            scanMode_ = SCAN_SPP;
            dirty_ = true;
            return;
        }
        if (hitRect(x, y, 156, 29, 88, 25)) {
            useAltPin_ = !useAltPin_;
            dirty_ = true;
            return;
        }
        if (hitRect(x, y, 248, 29, 66, 25)) {
            triggerScan(scanMode_);
            return;
        }

        // Device rows y=58..173 (5 rows x 23 px)
        if (y >= 58 && y < 173) {
            int row = (y - 58) / 23;
            int idx = btPageOffset_ + row;
            if (row >= 0 && row < 5 && idx >= 0 && idx < static_cast<int>(scanResults_.size())) {
                connectScanIndex(static_cast<size_t>(idx));
                return;
            }
        }

        // Footer row y=176..201
        if (hitRect(x, y, 6, 176, 58, 25)) {
            if (btPageOffset_ >= 5) {
                btPageOffset_ -= 5;
                dirty_ = true;
            }
            return;
        }
        if (hitRect(x, y, 110, 176, 58, 25)) {
            if (btPageOffset_ + 5 < static_cast<int>(scanResults_.size())) {
                btPageOffset_ += 5;
                dirty_ = true;
            }
            return;
        }
        if (hitRect(x, y, 174, 176, 68, 25)) {
            connectSavedDevice();
            return;
        }
        if (hitRect(x, y, 248, 176, 66, 25)) {
            disconnectBt();
            return;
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

    // Auto-poll PN532 on main page when connected & ready
    if (page_ == PAGE_MAIN && bt_.isConnected() && pn532_.isReady() &&
        (now - lastPollMs_ >= 1500)) {
        lastPollMs_ = now;
        uint8_t uid[7] = {};
        uint8_t uidLen = 0;
        uint16_t atqa = 0;
        uint8_t sak = 0;
        if (pn532_.inListPassiveTarget(uid, uidLen, atqa, sak, 350)) {
            String uidHex = bytesToHexStr(uid, uidLen);
            if (uidHex != lastPolledUid_) {
                drawOverlay("检测到标签", uidHex.c_str());
                FilamentInfo info;
                if (pn532_.readSelectedTarget(uid, uidLen, atqa, sak, info, [this](const char* msg) {
                        drawOverlay("正在读取耗材", msg);
                    }) == READ_OK) {
                    lastPolledUid_ = uidHex;
                    applyFilamentResult(info, true);
                }
                dirty_ = true;
            }
        } else {
            lastPolledUid_ = "";
        }
    }

    // Periodic top bar refresh (battery / connection state)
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

    bool btConn = bt_.isConnected();
    uint16_t dotCol = btConn ? kColGreen : (bt_.hasSavedDevice() ? kColYellow : kColMuted);
    g.fillCircle(12, 13, 5, dotCol);

    g.setTextColor(TFT_WHITE, kColBar);
    String btLabel = btConn ? bt_.connectedName() : "未连蓝牙";
    if (btLabel.length() > 13) btLabel = btLabel.substring(0, 12) + "..";
    g.setCursor(22, 5);
    g.print(btLabel);

    // PN532 status pill
    if (btConn) {
        uint16_t badgeCol = pn532_.isReady() ? kColGreen : kColYellow;
        g.fillRoundRect(136, 4, 84, 18, 4, badgeCol);
        g.setTextColor(TFT_BLACK, badgeCol);
        g.setCursor(141, 5);
        g.print(pn532_.isReady() ? pn532_.firmwareVersion() : "待握手");
    }

    // Battery info on right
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

    const char* lblA = (page_ == PAGE_BT_SCAN) ? "返回主页" : "蓝牙配对";
    const char* lblB = bt_.isConnected() ? "立即读卡" : "模拟刷卡";
    const char* lblC = (page_ == PAGE_HISTORY) ? "系统日志" : (page_ == PAGE_LOG ? "返回主页" : "历史记录");

    auto drawBtn = [&](int x, const char* txt, uint16_t bg) {
        g.fillRoundRect(x, 208, 100, 28, 6, bg);
        g.drawRoundRect(x, 208, 100, 28, 6, 0x5ACB);
        g.setTextColor(TFT_WHITE, bg);
        int tw = g.textWidth(txt);
        g.setCursor(x + (100 - tw) / 2, 214);
        g.print(txt);
    };

    drawBtn(4, lblA, page_ == PAGE_BT_SCAN ? kColAccent : kColPanel);
    drawBtn(110, lblB, bt_.isConnected() ? 0x1B6E : 0x24A8);
    drawBtn(216, lblC, (page_ == PAGE_HISTORY || page_ == PAGE_LOG) ? kColAccent : kColPanel);
}

void UiApp::drawMainPage(LovyanGFX& g) {
    if (!hasFilament_) {
        g.setFont(&fonts::efontCN_16);
        g.setTextColor(TFT_WHITE, kColBg);
        g.setCursor(20, 36);
        g.print("M5Core2 + PCR532 耗材读取器");

        auto drawAction = [&](int y, int h, const char* title, uint16_t bg) {
            g.fillRoundRect(20, y, 280, h, 8, bg);
            g.drawRoundRect(20, y, 280, h, 8, 0x7BEF);
            g.setTextColor(TFT_WHITE, bg);
            int tw = g.textWidth(title);
            g.setCursor(20 + (280 - tw) / 2, y + (h - 16) / 2);
            g.print(title);
        };

        drawAction(66, 38, "搜索并配对蓝牙设备", kColAccent);
        drawAction(112, 38, "模拟刷卡测试 (Bambu 标签)", 0x2549);

        if (bt_.hasSavedDevice()) {
            BtDeviceItem saved = bt_.getSavedDevice();
            String rec = String("回连上次: ") + (saved.name.length() ? saved.name : saved.address);
            if (rec.length() > 26) rec = rec.substring(0, 25) + "..";
            drawAction(158, 36, rec.c_str(), kColPanel);
        } else {
            g.setTextColor(kColMuted, kColBg);
            g.setCursor(20, 166);
            g.print("提示: PCR532 请单独接 USB 供电");
        }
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
    snprintf(line, sizeof(line), "%s | %s",
             currentFilament_.filamentType.c_str(),
             currentFilament_.materialId.length() ? currentFilament_.materialId.c_str() : "--");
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

    if (currentFilament_.dryingTempC > 0) {
        snprintf(line, sizeof(line), "烘干:%u°C %uh | %.2fmm",
                 currentFilament_.dryingTempC,
                 currentFilament_.dryingTimeH,
                 currentFilament_.filamentDiameterMm > 0.1f ? currentFilament_.filamentDiameterMm : 1.75f);
        g.setCursor(114, 118);
        g.print(line);
    }

    g.setTextColor(kColMuted, kColPanel);
    if (currentFilament_.productionDate.length()) {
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
    } else if (bt_.isConnected()) {
        g.print("自动轮询中，放上耗材即可读取");
    } else {
        g.print("演示模式 (连蓝牙后自动读取)");
    }

    if (bt_.isConnected()) {
        g.fillRoundRect(240, 176, 74, 24, 5, kColAccent);
        g.setTextColor(TFT_WHITE, kColAccent);
        g.setCursor(260, 180);
        g.print("重读");
    } else {
        g.fillRoundRect(214, 176, 100, 24, 5, 0x2549);
        g.setTextColor(TFT_WHITE, 0x2549);
        g.setCursor(224, 180);
        g.print("模拟下一盘");
    }
}

void UiApp::drawBtScanPage(LovyanGFX& g) {
    g.setFont(&fonts::efontCN_16);

    auto drawSmallBtn = [&](int x, int y, int w, int h, const char* txt, uint16_t bg) {
        g.fillRoundRect(x, y, w, h, 4, bg);
        g.drawRoundRect(x, y, w, h, 4, 0x5ACB);
        g.setTextColor(TFT_WHITE, bg);
        int tw = g.textWidth(txt);
        g.setCursor(x + (w - tw) / 2, y + 4);
        g.print(txt);
    };

    drawSmallBtn(6, 29, 46, 24, "全扫", scanMode_ == SCAN_ALL ? kColAccent : kColPanel);
    drawSmallBtn(56, 29, 46, 24, "BLE", scanMode_ == SCAN_BLE ? kColAccent : kColPanel);
    drawSmallBtn(106, 29, 46, 24, "SPP", scanMode_ == SCAN_SPP ? kColAccent : kColPanel);
    drawSmallBtn(156, 29, 88, 24, useAltPin_ ? "PIN:0000" : "PIN:1234", kColPanel);
    drawSmallBtn(248, 29, 66, 24, "扫描", 0x1B6E);

    if (scanResults_.empty()) {
        g.setTextColor(kColMuted, kColBg);
        g.setCursor(44, 104);
        g.print("点击右上角 [扫描] 搜索周围蓝牙设备");
    } else {
        int endIdx = btPageOffset_ + 5;
        if (endIdx > static_cast<int>(scanResults_.size())) {
            endIdx = static_cast<int>(scanResults_.size());
        }
        for (int i = btPageOffset_; i < endIdx; ++i) {
            int row = i - btPageOffset_;
            int ry = 58 + row * 23;
            const BtDeviceItem& d = scanResults_[i];
            bool sel = (i == selectedIdx_);
            uint16_t rowBg = sel ? 0x1B6E : kColPanel;
            g.fillRoundRect(6, ry, 308, 21, 4, rowBg);
            if (d.likelyReader) {
                g.drawRoundRect(6, ry, 308, 21, 4, kColYellow);
            }

            // Mode badge
            uint16_t badgeCol = (d.mode == BT_BLE) ? kColAccent : 0xD4A0;
            g.fillRoundRect(10, ry + 2, 34, 17, 3, badgeCol);
            g.setTextColor(TFT_BLACK, badgeCol);
            g.setCursor(13, ry + 3);
            g.print(d.mode == BT_BLE ? "BLE" : "SPP");

            // Device name or address
            g.setTextColor(TFT_WHITE, rowBg);
            String label = d.name.length() ? d.name : d.address;
            if (d.likelyReader) label = "* " + label;
            if (label.length() > 19) label = label.substring(0, 18) + "..";
            g.setCursor(50, ry + 3);
            g.print(label);

            // RSSI on right
            char rssiBuf[12];
            snprintf(rssiBuf, sizeof(rssiBuf), "%ddBm", d.rssi);
            g.setTextColor(kColMuted, rowBg);
            g.setCursor(254, ry + 3);
            g.print(rssiBuf);
        }
    }

    // Footer buttons y=176..200
    drawSmallBtn(6, 176, 58, 24, "上页", kColPanel);
    int totalPages = (static_cast<int>(scanResults_.size()) + 4) / 5;
    if (totalPages < 1) totalPages = 1;
    int curPage = (btPageOffset_ / 5) + 1;
    char pgBuf[12];
    snprintf(pgBuf, sizeof(pgBuf), "%d/%d", curPage, totalPages);
    g.setTextColor(kColMuted, kColBg);
    g.setCursor(74, 180);
    g.print(pgBuf);

    drawSmallBtn(110, 176, 58, 24, "下页", kColPanel);
    drawSmallBtn(174, 176, 68, 24, "回连", bt_.hasSavedDevice() ? 0x2549 : kColPanel);
    drawSmallBtn(248, 176, 66, 24, "断开", bt_.isConnected() ? kColRed : kColPanel);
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
    g.print("系统与蓝牙调试日志:");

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
        case PAGE_BT_SCAN:
            drawBtScanPage(g);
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
