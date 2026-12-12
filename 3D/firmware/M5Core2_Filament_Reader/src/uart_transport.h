#pragma once

#include "pn532_transport.h"

#include <Arduino.h>

/**
 * @brief HardwareSerial (Grove UART) transport for wired PN532 HSU modules.
 */
class UartTransport : public IPn532Transport {
public:
    explicit UartTransport(HardwareSerial& serial) : serial_(serial) {}

    bool begin(int rxPin, int txPin, const char* label, uint32_t baud = 115200) {
        if (connected_) {
            serial_.end();
            delay(10);
        }
        rxPin_ = rxPin;
        txPin_ = txPin;
        label_ = label ? String(label) : String("");
        serial_.begin(baud, SERIAL_8N1, rxPin, txPin);
        connected_ = true;
        flushRx();
        return true;
    }

    void end() {
        if (connected_) {
            serial_.end();
            connected_ = false;
        }
    }

    bool isConnected() override { return connected_; }

    size_t writeBytes(const uint8_t* data, size_t len) override {
        if (!connected_ || !data || len == 0) return 0;
        size_t written = serial_.write(data, len);
        serial_.flush();
        return written;
    }

    int available() override { return connected_ ? serial_.available() : 0; }

    int readByte() override { return connected_ ? serial_.read() : -1; }

    void flushRx() override {
        if (!connected_) return;
        while (serial_.available() > 0) {
            serial_.read();
        }
    }

    int rxPin() const { return rxPin_; }
    int txPin() const { return txPin_; }
    const char* label() const { return label_.c_str(); }

private:
    HardwareSerial& serial_;
    bool connected_ = false;
    int rxPin_ = -1;
    int txPin_ = -1;
    String label_;
};
