#include "bambu_rfid.h"
#include "pn532_hsu.h"
#include "uart_transport.h"
#include "ui_app.h"

#include <Arduino.h>
#include <M5Unified.h>

namespace {

UartTransport gUart(Serial2);
Pn532Hsu gPn532(gUart);
UiApp gUi(gUart, gPn532);
String gSerialCmdBuf;

void handleSerialCommand(const String& rawCmd) {
    String cmd = rawCmd;
    cmd.trim();
    if (cmd.isEmpty()) return;

    Serial.printf("[CLI] > %s\n", cmd.c_str());

    if (cmd == "status") {
        gUi.printStatus();
    } else if (cmd == "read") {
        gUi.triggerManualRead();
    } else if (cmd == "probe") {
        gUi.probePortC(true);
    } else if (cmd == "selftest") {
        bambuSelfTest();
    } else if (cmd == "ext_on") {
        M5.Power.setExtOutput(true);
        delay(180);
        Serial.printf("[POWER] Ext5V=%s\n", M5.Power.getExtOutput() ? "ON" : "OFF");
    } else if (cmd == "ext_off") {
        M5.Power.setExtOutput(false);
        delay(50);
        Serial.printf("[POWER] Ext5V=%s\n", M5.Power.getExtOutput() ? "ON" : "OFF");
    } else if (cmd == "demo") {
        gUi.triggerDemoFilament();
    } else if (cmd == "help") {
        Serial.println("[CLI] Commands: status | read | probe | selftest | ext_on | ext_off | demo | help");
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

    // Enable Grove 5V output for wired Port C PN532 V3 module
    M5.Power.setExtOutput(true);
    delay(200);

    M5.Display.setRotation(1);
    M5.Speaker.setVolume(100);

    Serial.begin(115200);
    delay(200);
    Serial.println();
    Serial.println("=======================================================");
    Serial.println("  M5Core2 Port C Filament Reader (No Bluetooth)");
    Serial.println("=======================================================");

    bambuSelfTest();

    gPn532.setLogCallback([](const char* msg) {
        gUi.appendLog(String(msg));
    });

    gUi.begin();
    gUi.probePortC(false);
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
