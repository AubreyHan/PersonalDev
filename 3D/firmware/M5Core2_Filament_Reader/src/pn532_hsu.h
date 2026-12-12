#pragma once

#include "bambu_rfid.h"
#include "pn532_transport.h"

#include <Arduino.h>
#include <functional>
#include <stdint.h>

enum ReadStatus : uint8_t {
    READ_OK = 0,
    READ_NO_CARD = 1,
    READ_NOT_CONNECTED = 2,
    READ_COMM_ERROR = 3,
    READ_RF_ERROR = 4,
};

class Pn532Hsu {
public:
    using StatusCb = std::function<void(const char*)>;
    using LogCb = std::function<void(const char*)>;

    explicit Pn532Hsu(IPn532Transport& transport) : transport_(transport) {}

    void setLogCallback(LogCb cb) { logCb_ = cb; }

    /**
     * @brief Send wakeup sequence, SAMConfiguration, GetFirmwareVersion, and RFConfiguration.
     */
    bool wakeupAndInit();

    bool isReady() const { return ready_; }
    void invalidate() {
        ready_ = false;
        firmwareVersion_ = "";
    }
    String firmwareVersion() const { return firmwareVersion_; }
    uint8_t lastStatus() const { return lastStatus_; }

    /**
     * @brief Power-cycle the PN532 RF field (OFF 15ms -> ON 15ms) to reset stalled cards.
     */
    bool rfFieldReset();

    /**
     * @brief Poll for one ISO14443A passive target.
     */
    bool inListPassiveTarget(uint8_t uid[7],
                             uint8_t& uidLen,
                             uint16_t& atqa,
                             uint8_t& sak,
                             uint32_t timeoutMs = 600);

    bool mifareAuthA(uint8_t blockAddr, const uint8_t keyA[6], const uint8_t uid4[4]);
    bool mifareReadBlock(uint8_t blockAddr, uint8_t out16[16]);

    /**
     * @brief Read an already-selected target (from inListPassiveTarget) into FilamentInfo.
     */
    ReadStatus readSelectedTarget(const uint8_t uid[7],
                                  uint8_t uidLen,
                                  uint16_t atqa,
                                  uint8_t sak,
                                  FilamentInfo& out,
                                  StatusCb progressCb = nullptr);

    /**
     * @brief Detect a tag and decode Bambu RFID / NTAG21x / generic MIFARE info.
     */
    ReadStatus readFilament(FilamentInfo& out, StatusCb progressCb = nullptr);

private:
    void logLine(const char* fmt, ...);
    bool sendCommandAndWaitResponse(uint8_t cmd,
                                    const uint8_t* params,
                                    size_t paramLen,
                                    uint8_t* respBuf,
                                    size_t& respLen,
                                    size_t maxRespLen,
                                    uint32_t timeoutMs = 800);
    bool readByteTimeout(uint8_t& outByte, uint32_t deadlineMs);
    bool waitForAck(uint32_t deadlineMs);
    bool waitForFrame(uint8_t expectedCmdResp,
                      uint8_t* outData,
                      size_t& outLen,
                      size_t maxOutLen,
                      uint32_t deadlineMs);

    IPn532Transport& transport_;
    bool ready_ = false;
    String firmwareVersion_;
    uint8_t lastStatus_ = 0;
    LogCb logCb_;
};
