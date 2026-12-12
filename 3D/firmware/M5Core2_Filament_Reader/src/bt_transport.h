#pragma once

#include "pn532_transport.h"

#include <Arduino.h>
#include <functional>
#include <stdint.h>
#include <vector>

enum BtMode : uint8_t {
    BT_NONE = 0,
    BT_BLE = 1,
    BT_SPP = 2,
};

enum ScanMode : uint8_t {
    SCAN_ALL = 0,
    SCAN_BLE = 1,
    SCAN_SPP = 2,
};

struct BtDeviceItem {
    String name;
    String address;
    BtMode mode = BT_NONE;
    uint8_t bleAddrType = 0;
    int rssi = -127;
    bool likelyReader = false;
};

class BtTransport : public IPn532Transport {
public:
    using StatusCb = std::function<void(const char*)>;
    using LogCb = std::function<void(const char*)>;

    void setLogCallback(LogCb cb);

    /**
     * @brief Initialize dual-mode Bluetooth (Classic BT Master first, BLE second).
     */
    bool begin();

    /**
     * @brief Scan for nearby BLE and/or Classic SPP Bluetooth devices.
     */
    bool scanDevices(ScanMode mode, std::vector<BtDeviceItem>& out, StatusCb progressCb = nullptr);

    /**
     * @brief Connect (and pair if needed) to the selected device, persisting to NVS on success.
     */
    bool connectDevice(const BtDeviceItem& dev, const char* pin = "1234", StatusCb statusCb = nullptr);

    bool hasSavedDevice();
    BtDeviceItem getSavedDevice();
    String getSavedPin();
    bool connectSaved(StatusCb statusCb = nullptr);
    void disconnect();

    bool isConnected() override;
    BtMode connectedMode() const { return activeMode_; }
    String connectedName() const { return activeName_; }
    String connectedAddress() const { return activeAddress_; }
    String activeServiceSummary() const { return serviceSummary_; }

    size_t writeBytes(const uint8_t* data, size_t len) override;
    int available() override;
    int readByte() override;
    void flushRx() override;

    // Called from BLE notification callback on BTC thread
    void pushRxBytes(const uint8_t* data, size_t len);
    void handleBleDisconnect();

private:
    void logLine(const char* fmt, ...);
    bool connectSpp(const BtDeviceItem& dev, const char* pin, StatusCb statusCb);
    bool connectBle(const BtDeviceItem& dev, StatusCb statusCb);
    void loadSavedFromNvs();
    void saveDeviceToNvs(const BtDeviceItem& dev, const char* pin);

    static constexpr size_t kRxBufSize = 1024;
    uint8_t rxBuf_[kRxBufSize] = {};
    volatile size_t rxHead_ = 0;
    volatile size_t rxTail_ = 0;
    portMUX_TYPE rxMux_ = portMUX_INITIALIZER_UNLOCKED;

    bool initialized_ = false;
    bool classicReady_ = false;
    bool bleReady_ = false;
    bool hasSavedCache_ = false;
    BtDeviceItem savedDevCache_;
    String savedPinCache_ = "1234";
    BtMode activeMode_ = BT_NONE;
    String activeName_;
    String activeAddress_;
    String serviceSummary_;
    LogCb logCb_;
};
