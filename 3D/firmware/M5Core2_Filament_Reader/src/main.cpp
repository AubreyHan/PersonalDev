#include "bambu_rfid.h"
#include "cloud_sync.h"
#include "local_store.h"
#include "pn532_hsu.h"
#include "uart_transport.h"
#include "ui_app.h"

#include <Arduino.h>
#include <M5Unified.h>

namespace {

UartTransport gUart(Serial2);
Pn532Hsu gPn532(gUart);
LocalStore gStore;
CloudSync gSync(gStore);
UiApp gUi(gUart, gPn532, gStore, gSync);
String gSerialCmdBuf;

void handleSerialCommand(const String& rawCmd) {
    String cmd = rawCmd;
    cmd.trim();
    if (cmd.isEmpty()) return;

    gUi.touchActivity();
    Serial.printf("[CLI] > %s\n", cmd.c_str());

    if (cmd == "status") {
        gUi.printStatus();
    } else if (cmd == "btn_a") {
        gUi.pressBtnA();
    } else if (cmd == "btn_b") {
        gUi.pressBtnB();
    } else if (cmd == "btn_c") {
        gUi.pressBtnC();
    } else if (cmd == "sync") {
        gSync.triggerSyncNow();
    } else if (cmd == "selftest") {
        bambuSelfTest();
    } else if (cmd == "help") {
        Serial.println("[CLI] Commands: status | btn_a | btn_b | btn_c | sync | selftest | help");
    } else {
        Serial.printf("[CLI] Unknown command: %s (type 'help')\n", cmd.c_str());
    }
}

}  // namespace

void setup() {
    auto cfg = M5.config();
    cfg.output_power = false;
    cfg.internal_imu = false;
    cfg.internal_mic = false;
    cfg.internal_rtc = false;
    cfg.internal_spk = false;
    cfg.external_display_value = 0;
    cfg.external_speaker_value = 0;
    cfg.led_brightness = 0;
    M5.begin(cfg);

    M5.Power.setExtOutput(false);
    M5.Power.setLed(0);
    M5.Power.setVibration(0);
    M5.Display.setRotation(0);
    M5.Display.setBrightness(100);
    setCpuFrequencyMhz(160);

    Serial.begin(115200);
    delay(150);
    Serial.println();
    Serial.println("=======================================================");
    Serial.println("  Bambu Filament Reader (Port C Low-Power Mode)");
    Serial.println("=======================================================");
    Serial.printf("[LCD] %dx%d rot=%d\n",
                  M5.Display.width(),
                  M5.Display.height(),
                  M5.Display.getRotation());

    gStore.begin();
    gUi.begin();
    gSync.begin();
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
