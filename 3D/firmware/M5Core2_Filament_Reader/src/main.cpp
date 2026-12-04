#include "bambu_rfid.h"
#include "bt_transport.h"
#include "pn532_hsu.h"
#include "ui_app.h"

#include <Arduino.h>
#include <M5Unified.h>

namespace {

BtTransport gBtTransport;
Pn532Hsu gPn532(gBtTransport);
UiApp gUi(gBtTransport, gPn532);
String gSerialCmdBuf;

void handleSerialCommand(const String& rawCmd) {
    String cmd = rawCmd;
    cmd.trim();
    if (cmd.isEmpty()) return;

    Serial.printf("[CLI] > %s\n", cmd.c_str());

    if (cmd == "status") {
        gUi.printStatus();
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
        Serial.println("[CLI] Commands: status | demo | scan_ble | scan_spp | scan_all | connect <idx> | connect_saved | read | disconnect");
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

    // Per user instruction: PCR532 will be externally powered; keep Grove 5V disabled
    M5.Power.setExtOutput(false);

    M5.Display.setRotation(1);
    M5.Speaker.setVolume(100);

    Serial.begin(115200);
    delay(200);
    Serial.println();
    Serial.println("=======================================================");
    Serial.println("  M5Core2 + Bluetooth PCR532 Filament Reader");
    Serial.println("=======================================================");

    bambuSelfTest();

    gBtTransport.setLogCallback([](const char* msg) {
        gUi.appendLog(String(msg));
    });
    gPn532.setLogCallback([](const char* msg) {
        gUi.appendLog(String(msg));
    });

    gBtTransport.begin();
    gUi.begin();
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
