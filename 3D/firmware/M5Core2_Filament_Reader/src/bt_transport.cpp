#include "bt_transport.h"

#include <BLEClient.h>
#include <BLEDevice.h>
#include <BLERemoteCharacteristic.h>
#include <BLERemoteService.h>
#include <BLEScan.h>
#include <BLESecurity.h>
#include <BluetoothSerial.h>
#include <Preferences.h>
#include <algorithm>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

namespace {

BluetoothSerial SerialBT;
BtTransport* gBt = nullptr;

BLEClient* gBleClient = nullptr;
BLERemoteCharacteristic* gBleTxChar = nullptr;
BLERemoteCharacteristic* gBleRxChar = nullptr;
bool gBleWriteWithResp = false;

constexpr const char* kNvsNamespace = "bt_nfc";

String toLowerTrim(const String& s) {
    String out = s;
    out.trim();
    out.toLowerCase();
    return out;
}

String shortUuid16(const String& uuidStr) {
    String low = toLowerTrim(uuidStr);
    // "0000xxxx-0000-1000-8000-00805f9b34fb"
    if (low.length() == 36 && low.startsWith("0000") && low.endsWith("-0000-1000-8000-00805f9b34fb")) {
        return low.substring(4, 8);
    }
    if (low.length() == 4) {
        return low;
    }
    return low;
}

bool isLikelyReaderNameOrUuid(const String& name, const String& extraUuid = "") {
    String up = name;
    up.toUpperCase();
    const char* kKeywords[] = {
        "PN532", "PCR", "NFC", "RFID", "MTOOL", "JDY", "HC-",
        "SPP", "BLE", "BT0", "UART", "SERIAL", "CH914", "DX-BT",
        "HM-10", "CC254"
    };
    for (const char* kw : kKeywords) {
        if (up.indexOf(kw) >= 0) return true;
    }
    if (extraUuid.length() > 0) {
        String su = shortUuid16(extraUuid);
        if (su == "ffe0" || su == "fff0" ||
            su == "6e400001-b5a3-f393-e0a9-e50e24dcca9e") {
            return true;
        }
    }
    return false;
}

bool parseMacBytes(const String& macStr, uint8_t out[6]) {
    unsigned int b[6] = {};
    if (sscanf(macStr.c_str(), "%x:%x:%x:%x:%x:%x",
               &b[0], &b[1], &b[2], &b[3], &b[4], &b[5]) != 6) {
        return false;
    }
    for (int i = 0; i < 6; ++i) {
        out[i] = static_cast<uint8_t>(b[i] & 0xFF);
    }
    return true;
}

String normalizeMacUpper(const String& s) {
    String out = s;
    out.trim();
    out.toUpperCase();
    return out;
}

class MyBleClientCallbacks : public BLEClientCallbacks {
public:
    void onConnect(BLEClient* pClient) override { (void)pClient; }
    void onDisconnect(BLEClient* pClient) override {
        (void)pClient;
        if (gBt) {
            gBt->handleBleDisconnect();
        }
    }
};

class MyBleSecurityCallbacks : public BLESecurityCallbacks {
public:
    uint32_t onPassKeyRequest() override { return 1234; }
    void onPassKeyNotify(uint32_t pass_key) override { (void)pass_key; }
    bool onSecurityRequest() override { return true; }
    void onAuthenticationComplete(esp_ble_auth_cmpl_t auth_cmpl) override {
        (void)auth_cmpl;
    }
    bool onConfirmPIN(uint32_t pin) override {
        (void)pin;
        return true;
    }
};

MyBleClientCallbacks gBleClientCb;
MyBleSecurityCallbacks gBleSecCb;

void bleNotifyCallback(BLERemoteCharacteristic* pChar,
                       uint8_t* pData,
                       size_t length,
                       bool isNotify) {
    (void)pChar;
    (void)isNotify;
    if (gBt && pData && length > 0) {
        gBt->pushRxBytes(pData, length);
    }
}

void pickCharsInService(BLERemoteService* svc,
                        BLERemoteCharacteristic*& outTx,
                        BLERemoteCharacteristic*& outRx,
                        bool& outWriteWithResp) {
    outTx = nullptr;
    outRx = nullptr;
    outWriteWithResp = false;

    auto* chars = svc->getCharacteristics();
    if (!chars) return;

    // Collect candidates, preferring distinct known UART UUIDs when present
    BLERemoteCharacteristic* writeNR = nullptr;
    BLERemoteCharacteristic* writeResp = nullptr;
    BLERemoteCharacteristic* notifyCh = nullptr;
    BLERemoteCharacteristic* indicateCh = nullptr;

    for (auto& kv : *chars) {
        BLERemoteCharacteristic* ch = kv.second;
        if (!ch) continue;
        String su = shortUuid16(String(ch->getUUID().toString().c_str()));
        bool canWnr = ch->canWriteNoResponse();
        bool canW = ch->canWrite();
        bool canN = ch->canNotify();
        bool canI = ch->canIndicate();

        // Explicit well-known UART mappings inside NUS / FFE0 / FFF0
        if (su == "6e400002-b5a3-f393-e0a9-e50e24dcca9e" && (canWnr || canW)) {
            outTx = ch;
            outWriteWithResp = !canWnr;
        } else if (su == "6e400003-b5a3-f393-e0a9-e50e24dcca9e" && (canN || canI)) {
            outRx = ch;
        }

        if (!writeNR && canWnr) writeNR = ch;
        if (!writeResp && canW) writeResp = ch;
        if (!notifyCh && canN) notifyCh = ch;
        if (!indicateCh && canI) indicateCh = ch;
    }

    if (!outTx) {
        if (writeNR) {
            outTx = writeNR;
            outWriteWithResp = false;
        } else if (writeResp) {
            outTx = writeResp;
            outWriteWithResp = true;
        }
    }
    if (!outRx) {
        outRx = notifyCh ? notifyCh : indicateCh;
    }
}

}  // namespace

void BtTransport::setLogCallback(LogCb cb) {
    logCb_ = cb;
}

void BtTransport::logLine(const char* fmt, ...) {
    char buf[180];
    va_list args;
    va_start(args, fmt);
    vsnprintf(buf, sizeof(buf), fmt, args);
    va_end(args);
    Serial.println(buf);
    if (logCb_) {
        logCb_(buf);
    }
}

void BtTransport::pushRxBytes(const uint8_t* data, size_t len) {
    portENTER_CRITICAL(&rxMux_);
    for (size_t i = 0; i < len; ++i) {
        size_t next = (rxHead_ + 1) % kRxBufSize;
        if (next != rxTail_) {
            rxBuf_[rxHead_] = data[i];
            rxHead_ = next;
        }
    }
    portEXIT_CRITICAL(&rxMux_);
}

void BtTransport::handleBleDisconnect() {
    if (activeMode_ == BT_BLE) {
        // Called from Bluedroid BTC task; avoid calling UI logCb_ across threads
        Serial.printf("[BT-BLE] Disconnected from %s\n", activeName_.c_str());
        activeMode_ = BT_NONE;
        gBleTxChar = nullptr;
        gBleRxChar = nullptr;
        serviceSummary_ = "";
    }
}

bool BtTransport::begin() {
    if (initialized_) return true;
    gBt = this;

    // 1. CRITICAL: Initialize Classic Bluetooth (SPP Master) FIRST in BTDM mode
    SerialBT.enableSSP();
    SerialBT.onConfirmRequest([](uint32_t num_val) {
        Serial.printf("[BT-SPP] SSP confirm %06lu -> YES\n", (unsigned long)num_val);
        SerialBT.confirmReply(true);
    });
    SerialBT.onAuthComplete([](boolean ok) {
        Serial.printf("[BT-SPP] Auth %s\n", ok ? "OK" : "FAIL");
    });

    classicReady_ = SerialBT.begin("M5Core2_NFC", true);
    logLine(classicReady_ ? "[BT] Classic BT Master OK" : "[BT] Classic BT Master FAIL");

    // 2. Initialize BLE SECOND
    BLEDevice::init("M5Core2_NFC");
    BLEDevice::setSecurityCallbacks(&gBleSecCb);
    BLESecurity sec;
    sec.setAuthenticationMode(ESP_LE_AUTH_BOND);
    sec.setCapability(ESP_IO_CAP_NONE);
    sec.setInitEncryptionKey(ESP_BLE_ENC_KEY_MASK | ESP_BLE_ID_KEY_MASK);
    bleReady_ = true;
    logLine("[BT] BLE Client OK");

    initialized_ = classicReady_ || bleReady_;
    loadSavedFromNvs();
    return initialized_;
}

bool BtTransport::scanDevices(ScanMode mode, std::vector<BtDeviceItem>& out, StatusCb progressCb) {
    out.clear();
    if (!initialized_) return false;

    disconnect();
    delay(80);

    auto upsertDevice = [&](const BtDeviceItem& cand) {
        for (auto& existing : out) {
            if (existing.mode == cand.mode && existing.address == cand.address) {
                if (existing.name.isEmpty() && cand.name.length() > 0) {
                    existing.name = cand.name;
                }
                if (cand.rssi > existing.rssi) {
                    existing.rssi = cand.rssi;
                }
                existing.likelyReader = existing.likelyReader || cand.likelyReader;
                return;
            }
        }
        out.push_back(cand);
    };

    if ((mode == SCAN_ALL || mode == SCAN_BLE) && bleReady_) {
        if (progressCb) progressCb("正在扫描 BLE (4秒)...");
        logLine("[BT-SCAN] Starting BLE scan (4s)...");
        BLEScan* scan = BLEDevice::getScan();
        scan->setActiveScan(true);
        scan->setInterval(100);
        scan->setWindow(99);
        BLEScanResults results = scan->start(4, false);
        int count = results.getCount();
        for (int i = 0; i < count; ++i) {
            BLEAdvertisedDevice d = results.getDevice(i);
            BtDeviceItem item;
            item.mode = BT_BLE;
            item.address = normalizeMacUpper(String(d.getAddress().toString().c_str()));
            item.bleAddrType = static_cast<uint8_t>(d.getAddressType());
            item.rssi = d.getRSSI();
            item.name = d.haveName() ? String(d.getName().c_str()) : String("");
            item.name.trim();
            String svcUuid = d.haveServiceUUID() ? String(d.getServiceUUID().toString().c_str()) : String("");
            item.likelyReader = isLikelyReaderNameOrUuid(item.name, svcUuid);
            upsertDevice(item);
        }
        scan->clearResults();
        logLine("[BT-SCAN] BLE found %d raw entries", count);
    }

    if ((mode == SCAN_ALL || mode == SCAN_SPP) && classicReady_) {
        if (progressCb) progressCb("正在扫描经典蓝牙 SPP (6秒)...");
        logLine("[BT-SCAN] Starting Classic SPP scan (6.4s)...");
        BTScanResults* sppRes = SerialBT.discover(6400);
        if (sppRes) {
            int count = sppRes->getCount();
            for (int i = 0; i < count; ++i) {
                BTAdvertisedDevice* d = sppRes->getDevice(i);
                if (!d) continue;
                BtDeviceItem item;
                item.mode = BT_SPP;
                item.address = normalizeMacUpper(d->getAddress().toString(true));
                item.bleAddrType = 0;
                item.rssi = d->haveRSSI() ? d->getRSSI() : -99;
                item.name = d->haveName() ? String(d->getName().c_str()) : String("");
                item.name.trim();
                item.likelyReader = isLikelyReaderNameOrUuid(item.name);
                upsertDevice(item);
            }
            logLine("[BT-SCAN] SPP found %d raw entries", count);
        } else {
            logLine("[BT-SCAN] SPP discover returned null");
        }
        SerialBT.discoverClear();
    }

    std::sort(out.begin(), out.end(), [](const BtDeviceItem& a, const BtDeviceItem& b) {
        if (a.likelyReader != b.likelyReader) return a.likelyReader > b.likelyReader;
        bool aNamed = a.name.length() > 0;
        bool bNamed = b.name.length() > 0;
        if (aNamed != bNamed) return aNamed > bNamed;
        return a.rssi > b.rssi;
    });

    if (out.size() > 30) {
        out.resize(30);
    }

    for (size_t i = 0; i < out.size(); ++i) {
        logLine("[BT-SCAN] #%u [%s] %s (%s) RSSI=%d%s",
                static_cast<unsigned>(i),
                out[i].mode == BT_BLE ? "BLE" : "SPP",
                out[i].name.length() ? out[i].name.c_str() : "<无名称>",
                out[i].address.c_str(),
                out[i].rssi,
                out[i].likelyReader ? " *" : "");
    }
    return true;
}

bool BtTransport::connectDevice(const BtDeviceItem& dev, const char* pin, StatusCb statusCb) {
    disconnect();
    delay(80);
    flushRx();

    const char* usePin = (pin && strlen(pin) > 0) ? pin : "1234";
    bool ok = false;
    if (dev.mode == BT_SPP) {
        ok = connectSpp(dev, usePin, statusCb);
    } else if (dev.mode == BT_BLE) {
        ok = connectBle(dev, statusCb);
    }

    if (ok) {
        saveDeviceToNvs(dev, usePin);
    }
    return ok;
}

bool BtTransport::connectSpp(const BtDeviceItem& dev, const char* pin, StatusCb statusCb) {
    if (!classicReady_) return false;
    uint8_t mac[6] = {};
    if (!parseMacBytes(dev.address, mac)) {
        logLine("[BT-SPP] Invalid MAC: %s", dev.address.c_str());
        return false;
    }

    if (statusCb) statusCb("正在配对经典蓝牙 SPP...");
    logLine("[BT-SPP] Connecting to %s (%s) PIN=%s",
            dev.name.c_str(), dev.address.c_str(), pin);
    SerialBT.setPin(pin);

    if (!SerialBT.connect(mac)) {
        logLine("[BT-SPP] Connect failed");
        return false;
    }

    activeMode_ = BT_SPP;
    activeName_ = dev.name.length() ? dev.name : dev.address;
    activeAddress_ = dev.address;
    serviceSummary_ = "SPP";
    logLine("[BT-SPP] Connected OK!");
    return true;
}

bool BtTransport::connectBle(const BtDeviceItem& dev, StatusCb statusCb) {
    if (!bleReady_) return false;

    if (gBleClient) {
        if (gBleClient->isConnected()) {
            gBleClient->disconnect();
            uint32_t waitEnd = millis() + 600;
            while (gBleClient->isConnected() && static_cast<int32_t>(millis() - waitEnd) < 0) {
                delay(20);
            }
            delay(60);
        }
        delete gBleClient;
        gBleClient = nullptr;
    }

    gBleTxChar = nullptr;
    gBleRxChar = nullptr;
    gBleWriteWithResp = false;

    if (statusCb) statusCb("正在连接 BLE 设备...");
    logLine("[BT-BLE] Connecting to %s (%s type=%u)",
            dev.name.c_str(), dev.address.c_str(), dev.bleAddrType);

    gBleClient = BLEDevice::createClient();
    gBleClient->setClientCallbacks(&gBleClientCb);

    BLEAddress addr(std::string(dev.address.c_str()));
    bool connected = gBleClient->connect(
        addr, static_cast<esp_ble_addr_type_t>(dev.bleAddrType));
    if (!connected && dev.bleAddrType == BLE_ADDR_TYPE_PUBLIC) {
        // Retry as random address in case MAC wasn't from a fresh scan
        connected = gBleClient->connect(addr, BLE_ADDR_TYPE_RANDOM);
    }
    if (!connected) {
        logLine("[BT-BLE] Connect failed");
        delete gBleClient;
        gBleClient = nullptr;
        return false;
    }

    gBleClient->setMTU(247);
    if (statusCb) statusCb("枚举 GATT 串口服务...");

    auto* services = gBleClient->getServices();
    if (!services || services->empty()) {
        logLine("[BT-BLE] No GATT services found");
        gBleClient->disconnect();
        return false;
    }

    // Log all discovered services & characteristics for diagnostics
    for (auto& sKv : *services) {
        BLERemoteService* svc = sKv.second;
        if (!svc) continue;
        String su(svc->getUUID().toString().c_str());
        logLine("[BLE-SVC] %s", su.c_str());
        auto* chars = svc->getCharacteristics();
        if (chars) {
            for (auto& cKv : *chars) {
                BLERemoteCharacteristic* ch = cKv.second;
                if (!ch) continue;
                logLine("  [CHAR] %s [%s%s%s%s]",
                        ch->getUUID().toString().c_str(),
                        ch->canWrite() ? "W" : "",
                        ch->canWriteNoResponse() ? "w" : "",
                        ch->canNotify() ? "N" : "",
                        ch->canIndicate() ? "I" : "");
            }
        }
    }

    // Priority match: 1) FFE0, 2) FFF0, 3) Nordic NUS, 4) ISSC, 5) fallback UART-like
    const char* kPreferredServices[] = {
        "ffe0",
        "fff0",
        "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
        "49535343-fe7d-4ae5-8fa9-9fafd205e455"
    };

    BLERemoteCharacteristic* pickedTx = nullptr;
    BLERemoteCharacteristic* pickedRx = nullptr;
    bool pickedWResp = false;
    String pickedSvcLabel;

    for (const char* targetUuid : kPreferredServices) {
        for (auto& sKv : *services) {
            BLERemoteService* svc = sKv.second;
            if (!svc) continue;
            String su = shortUuid16(String(svc->getUUID().toString().c_str()));
            if (su == targetUuid) {
                BLERemoteCharacteristic* tx = nullptr;
                BLERemoteCharacteristic* rx = nullptr;
                bool wr = false;
                pickCharsInService(svc, tx, rx, wr);
                if (tx && rx) {
                    pickedTx = tx;
                    pickedRx = rx;
                    pickedWResp = wr;
                    pickedSvcLabel = su;
                    break;
                }
            }
        }
        if (pickedTx && pickedRx) break;
    }

    // Fallback: first non-standard service with both write and notify/indicate
    if (!pickedTx || !pickedRx) {
        for (auto& sKv : *services) {
            BLERemoteService* svc = sKv.second;
            if (!svc) continue;
            String su = shortUuid16(String(svc->getUUID().toString().c_str()));
            if (su == "1800" || su == "1801" || su == "180a" || su == "180f") continue;
            BLERemoteCharacteristic* tx = nullptr;
            BLERemoteCharacteristic* rx = nullptr;
            bool wr = false;
            pickCharsInService(svc, tx, rx, wr);
            if (tx && rx) {
                pickedTx = tx;
                pickedRx = rx;
                pickedWResp = wr;
                pickedSvcLabel = su;
                break;
            }
        }
    }

    if (!pickedTx || !pickedRx) {
        logLine("[BT-BLE] No UART-compatible TX/RX characteristics found");
        gBleClient->disconnect();
        return false;
    }

    gBleTxChar = pickedTx;
    gBleRxChar = pickedRx;
    gBleWriteWithResp = pickedWResp;

    bool useNotify = pickedRx->canNotify();
    pickedRx->registerForNotify(bleNotifyCallback, useNotify, true);

    activeMode_ = BT_BLE;
    activeName_ = dev.name.length() ? dev.name : dev.address;
    activeAddress_ = dev.address;
    serviceSummary_ = String("BLE ") + pickedSvcLabel.substring(0, 8);
    logLine("[BT-BLE] Bound TX=%s RX=%s (%s)",
            pickedTx->getUUID().toString().c_str(),
            pickedRx->getUUID().toString().c_str(),
            useNotify ? "Notify" : "Indicate");
    return true;
}

void BtTransport::loadSavedFromNvs() {
    hasSavedCache_ = false;
    savedDevCache_ = BtDeviceItem{};
    savedPinCache_ = "1234";

    Preferences prefs;
    if (!prefs.begin(kNvsNamespace, false)) return;
    String addr = prefs.getString("addr", "");
    uint8_t mode = prefs.getUChar("mode", 0);
    if (addr.length() >= 11 && (mode == BT_BLE || mode == BT_SPP)) {
        hasSavedCache_ = true;
        savedDevCache_.name = prefs.getString("name", "");
        savedDevCache_.address = addr;
        savedDevCache_.mode = static_cast<BtMode>(mode);
        savedDevCache_.bleAddrType = prefs.getUChar("atype", 0);
        savedPinCache_ = prefs.getString("pin", "1234");
    }
    prefs.end();
}

void BtTransport::saveDeviceToNvs(const BtDeviceItem& dev, const char* pin) {
    savedDevCache_ = dev;
    savedPinCache_ = (pin && strlen(pin) > 0) ? String(pin) : String("1234");
    hasSavedCache_ = true;

    Preferences prefs;
    if (!prefs.begin(kNvsNamespace, false)) return;
    prefs.putString("name", dev.name);
    prefs.putString("addr", dev.address);
    prefs.putUChar("mode", static_cast<uint8_t>(dev.mode));
    prefs.putUChar("atype", dev.bleAddrType);
    prefs.putString("pin", savedPinCache_);
    prefs.end();
    logLine("[BT] Saved device to NVS: %s (%s)", dev.name.c_str(), dev.address.c_str());
}

bool BtTransport::hasSavedDevice() {
    return hasSavedCache_;
}

BtDeviceItem BtTransport::getSavedDevice() {
    return savedDevCache_;
}

String BtTransport::getSavedPin() {
    return savedPinCache_;
}

bool BtTransport::connectSaved(StatusCb statusCb) {
    if (!hasSavedDevice()) return false;
    BtDeviceItem dev = getSavedDevice();
    String pin = getSavedPin();
    return connectDevice(dev, pin.c_str(), statusCb);
}

void BtTransport::disconnect() {
    if (activeMode_ == BT_SPP) {
        if (SerialBT.connected()) {
            SerialBT.disconnect();
        }
    } else if (activeMode_ == BT_BLE) {
        if (gBleClient && gBleClient->isConnected()) {
            gBleClient->disconnect();
            uint32_t waitEnd = millis() + 500;
            while (gBleClient->isConnected() && static_cast<int32_t>(millis() - waitEnd) < 0) {
                delay(20);
            }
        }
    }
    activeMode_ = BT_NONE;
    activeName_ = "";
    activeAddress_ = "";
    serviceSummary_ = "";
    gBleTxChar = nullptr;
    gBleRxChar = nullptr;
    flushRx();
}

bool BtTransport::isConnected() {
    if (activeMode_ == BT_SPP) {
        if (!SerialBT.connected()) {
            activeMode_ = BT_NONE;
            serviceSummary_ = "";
            return false;
        }
        return true;
    }
    if (activeMode_ == BT_BLE) {
        if (!gBleClient || !gBleClient->isConnected()) {
            activeMode_ = BT_NONE;
            gBleTxChar = nullptr;
            gBleRxChar = nullptr;
            serviceSummary_ = "";
            return false;
        }
        return true;
    }
    return false;
}

size_t BtTransport::writeBytes(const uint8_t* data, size_t len) {
    if (!isConnected() || !data || len == 0) return 0;
    if (activeMode_ == BT_SPP) {
        size_t sent = SerialBT.write(data, len);
        SerialBT.flush();
        return sent;
    }
    if (activeMode_ == BT_BLE && gBleTxChar) {
        size_t offset = 0;
        while (offset < len) {
            size_t chunk = len - offset;
            if (chunk > 20) chunk = 20;
            gBleTxChar->writeValue(const_cast<uint8_t*>(data + offset), chunk, gBleWriteWithResp);
            offset += chunk;
            if (offset < len) delay(5);
        }
        return offset;
    }
    return 0;
}

int BtTransport::available() {
    if (activeMode_ == BT_SPP) {
        return SerialBT.available();
    }
    if (activeMode_ == BT_BLE) {
        portENTER_CRITICAL(&rxMux_);
        size_t avail = (rxHead_ + kRxBufSize - rxTail_) % kRxBufSize;
        portEXIT_CRITICAL(&rxMux_);
        return static_cast<int>(avail);
    }
    return 0;
}

int BtTransport::readByte() {
    if (activeMode_ == BT_SPP) {
        return SerialBT.read();
    }
    if (activeMode_ == BT_BLE) {
        int val = -1;
        portENTER_CRITICAL(&rxMux_);
        if (rxHead_ != rxTail_) {
            val = rxBuf_[rxTail_];
            rxTail_ = (rxTail_ + 1) % kRxBufSize;
        }
        portEXIT_CRITICAL(&rxMux_);
        return val;
    }
    return -1;
}

void BtTransport::flushRx() {
    if (activeMode_ == BT_SPP) {
        while (SerialBT.available() > 0) {
            SerialBT.read();
        }
    }
    portENTER_CRITICAL(&rxMux_);
    rxHead_ = 0;
    rxTail_ = 0;
    portEXIT_CRITICAL(&rxMux_);
}
