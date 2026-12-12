#include "bambu_rfid.h"
#include "bt_transport.h"
#include "pn532_hsu.h"
#include "uart_transport.h"
#include "ui_app.h"

#include <Arduino.h>
#include <M5Unified.h>
#include <Wire.h>

namespace {

BtTransport gBtTransport;
Pn532Hsu gPn532(gBtTransport);
UartTransport gUartTransport(Serial2);
Pn532Hsu gWiredPn532(gUartTransport);
UiApp gUi(gBtTransport, gPn532);
String gSerialCmdBuf;

struct UartPinCandidate {
    int rxPin;
    int txPin;
    const char* label;
};

void diagGrovePins() {
    gUartTransport.end();
    pinMode(13, INPUT_PULLDOWN);
    pinMode(14, INPUT_PULLDOWN);
    pinMode(32, INPUT_PULLDOWN);
    pinMode(33, INPUT_PULLDOWN);
    pinMode(26, INPUT_PULLDOWN);
    pinMode(36, INPUT);
    delay(10);
    Serial.printf("[DIAG] GPIO(pd): C(G13=%d G14=%d) | A(G32=%d G33=%d) | B(G26=%d G36_in=%d)\n",
                  digitalRead(13), digitalRead(14),
                  digitalRead(32), digitalRead(33),
                  digitalRead(26), digitalRead(36));
}

void dumpRawUartBurst(const char* label) {
    static const uint8_t kWakeupSam[28] = {
        0x55, 0x55, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0xFF, 0x05, 0xFB, 0xD4, 0x14, 0x01, 0x14, 0x01, 0x02, 0x00
    };
    gUartTransport.flushRx();
    gUartTransport.writeBytes(kWakeupSam, sizeof(kWakeupSam));

    uint8_t raw[32] = {};
    size_t count = 0;
    uint32_t startMs = millis();
    while ((millis() - startMs) < 250 && count < sizeof(raw)) {
        if (gUartTransport.available() > 0) {
            int b = gUartTransport.readByte();
            if (b >= 0) {
                raw[count++] = static_cast<uint8_t>(b);
            }
        } else {
            delay(2);
        }
    }

    char hexStr[100] = {};
    size_t pos = 0;
    for (size_t i = 0; i < count && (pos + 4) < sizeof(hexStr); ++i) {
        pos += snprintf(hexStr + pos, sizeof(hexStr) - pos, "%s%02X", i == 0 ? "" : " ", raw[i]);
    }
    Serial.printf("[DIAG] Raw RX on %s: %u bytes [%s]\n",
                  label, static_cast<unsigned>(count), hexStr);
}

uint8_t probeI2cAddr24(int sdaPin, int sclPin) {
    Wire.begin(sdaPin, sclPin, 100000);
    delay(15);
    Wire.beginTransmission(0x24);
    uint8_t err = Wire.endTransmission();
    delay(10);
    Wire.beginTransmission(0x24);
    err = Wire.endTransmission();
    Wire.end();
    return err;
}

void readAndReportWiredCard() {
    uint8_t uid[7] = {};
    uint8_t uidLen = 0;
    uint16_t atqa = 0;
    uint8_t sak = 0;
    if (!gWiredPn532.inListPassiveTarget(uid, uidLen, atqa, sak, 500)) {
        Serial.println("[WIRED] No card detected right now");
        return;
    }

    String uidHex = bytesToHexStr(uid, uidLen);
    Serial.printf("[WIRED] Card present UID=%s ATQA=0x%04X SAK=0x%02X\n",
                  uidHex.c_str(), atqa, sak);
    FilamentInfo info;
    if (gWiredPn532.readSelectedTarget(uid, uidLen, atqa, sak, info) == READ_OK) {
        M5.Speaker.tone(1800, 60);
        Serial.print("[FILAMENT] ");
        Serial.println(filamentToJson(info));
        gUi.appendLog(String("[有线] ") + info.detailedType + " (" +
                      formatRgbHex(info.colorRGBA1) + ") UID=" + info.uidHex);
    } else {
        Serial.printf("[WIRED] Failed to read card UID=%s\n", uidHex.c_str());
    }
}

bool probeWiredPn532() {
    Serial.printf("[WIRED] Power: Ext5V=%s | Bat=%d%% (%d mV)\n",
                  M5.Power.getExtOutput() ? "ON" : "OFF",
                  static_cast<int>(M5.Power.getBatteryLevel()),
                  static_cast<int>(M5.Power.getBatteryVoltage()));
    diagGrovePins();

    static const UartPinCandidate kCandidates[] = {
        {13, 14, "Port C"},
        {14, 13, "Port C swapped"},
        {32, 33, "Port A"},
        {33, 32, "Port A swapped"},
        {36, 26, "Port B"},
    };

    for (const auto& c : kCandidates) {
        Serial.printf("[WIRED] Probing %s (RX=G%d, TX=G%d @ 115200)...\n",
                      c.label, c.rxPin, c.txPin);
        gUartTransport.begin(c.rxPin, c.txPin, c.label, 115200);
        delay(20);
        if (gWiredPn532.wakeupAndInit()) {
            String msg = String("有线识别成功: ") + gWiredPn532.firmwareVersion() +
                         " @ " + c.label + " (RX=G" + String(c.rxPin) +
                         ", TX=G" + String(c.txPin) + ")";
            Serial.printf("[WIRED] FOUND %s on %s (RX=G%d, TX=G%d)\n",
                          gWiredPn532.firmwareVersion().c_str(),
                          c.label,
                          c.rxPin,
                          c.txPin);
            gUi.appendLog(msg);
            readAndReportWiredCard();
            return true;
        }
        Serial.printf("[WIRED] No response on %s (RX=G%d, TX=G%d)\n",
                      c.label, c.rxPin, c.txPin);
        dumpRawUartBurst(c.label);
    }

    gUartTransport.end();
    uint8_t i2cA = probeI2cAddr24(32, 33);
    uint8_t i2cC = probeI2cAddr24(13, 14);
    Serial.printf("[DIAG] I2C 0x24 on Port A (32/33): err=%u | Port C (13/14): err=%u\n",
                  static_cast<unsigned>(i2cA), static_cast<unsigned>(i2cC));

    Serial.println("[WIRED] NOT FOUND on Port C, Port A, or Port B");
    gUi.appendLog("未在 Port C / Port A / Port B 检测到 PN532");
    return false;
}

void handleSerialCommand(const String& rawCmd) {
    String cmd = rawCmd;
    cmd.trim();
    if (cmd.isEmpty()) return;

    Serial.printf("[CLI] > %s\n", cmd.c_str());

    if (cmd == "status") {
        gUi.printStatus();
        Serial.printf("[WIRED] Ext5V=%s | Connected=%s | Ready=%s | Ver=%s\n",
                      M5.Power.getExtOutput() ? "ON" : "OFF",
                      gUartTransport.isConnected() ? "YES" : "NO",
                      gWiredPn532.isReady() ? "YES" : "NO",
                      gWiredPn532.firmwareVersion().c_str());
    } else if (cmd == "probe") {
        probeWiredPn532();
    } else if (cmd == "read_wired") {
        if (!gWiredPn532.isReady() && !probeWiredPn532()) {
            return;
        }
        readAndReportWiredCard();
    } else if (cmd == "ext_on") {
        M5.Power.setExtOutput(true);
        delay(100);
        Serial.printf("[POWER] Ext5V=%s\n", M5.Power.getExtOutput() ? "ON" : "OFF");
    } else if (cmd == "ext_off") {
        M5.Power.setExtOutput(false);
        delay(50);
        Serial.printf("[POWER] Ext5V=%s\n", M5.Power.getExtOutput() ? "ON" : "OFF");
    } else if (cmd == "demo") {
        gUi.triggerDemoFilament();
    } else if (cmd == "scan_ble") {
        gUi.triggerScan(SCAN_BLE);
    } else if (cmd == "scan_spp") {
        gUi.triggerScan(SCAN_SPP);
    } else if (cmd == "scan_all") {
        gUi.triggerScan(SCAN_ALL);
    } else if (cmd == "connect_saved") {
        gUi.connectSavedDevice();
    } else if (cmd.startsWith("connect ")) {
        int idx = cmd.substring(8).toInt();
        if (idx >= 0 && static_cast<size_t>(idx) < gUi.scanResults().size()) {
            gUi.connectScanIndex(static_cast<size_t>(idx));
        } else {
            Serial.printf("[CLI] Invalid index %d (count=%u)\n",
                          idx, static_cast<unsigned>(gUi.scanResults().size()));
        }
    } else if (cmd == "read") {
        gUi.triggerManualRead();
    } else if (cmd == "disconnect") {
        gUi.disconnectBt();
    } else if (cmd == "help") {
        Serial.println("[CLI] Commands: status | probe | read_wired | ext_on | ext_off | demo | scan_ble | scan_spp | scan_all | connect <idx> | connect_saved | read | disconnect");
    } else {
        Serial.printf("[CLI] Unknown command: %s (type 'help')\n", cmd.c_str());
    }
}

}  // namespace

void setup() {
    auto cfg = M5.config();
    cfg.internal_imu = false;
    cfg.internal_mic = false;
    cfg.internal_rtc = true;
    cfg.internal_spk = true;
    M5.begin(cfg);

    // Enable Grove 5V output for wired PN532 V3 module and wait for LDO startup
    M5.Power.setExtOutput(true);
    delay(200);

    M5.Display.setRotation(1);
    M5.Speaker.setVolume(100);

    Serial.begin(115200);
    delay(200);
    Serial.println();
    Serial.println("=======================================================");
    Serial.println("  M5Core2 + Wired/BT PN532 Filament Reader");
    Serial.println("=======================================================");

    bambuSelfTest();

    gBtTransport.setLogCallback([](const char* msg) {
        gUi.appendLog(String(msg));
    });
    gPn532.setLogCallback([](const char* msg) {
        gUi.appendLog(String(msg));
    });
    gWiredPn532.setLogCallback([](const char* msg) {
        gUi.appendLog(String(msg));
    });

    gBtTransport.begin();
    gUi.begin();
    probeWiredPn532();
    gUi.printStatus();
}

void loop() {
    while (Serial.available() > 0) {
        char c = static_cast<char>(Serial.read());
        if (c == '\r' || c == '\n') {
            if (gSerialCmdBuf.length() > 0) {
                handleSerialCommand(gSerialCmdBuf);
                gSerialCmdBuf = "";
            }
        } else if (gSerialCmdBuf.length() < 96) {
            gSerialCmdBuf += c;
        }
    }

    gUi.update();
    delay(15);
}
