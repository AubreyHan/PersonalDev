#include "pn532_hsu.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

namespace {
constexpr uint8_t kPn532HostToPn = 0xD4;
constexpr uint8_t kPn532PnToHost = 0xD5;

constexpr uint8_t kCmdGetFirmwareVersion = 0x02;
constexpr uint8_t kCmdSamConfiguration = 0x14;
constexpr uint8_t kCmdRfConfiguration = 0x32;
constexpr uint8_t kCmdInDataExchange = 0x40;
constexpr uint8_t kCmdInListPassiveTarget = 0x4A;

constexpr uint8_t kMifareAuthA = 0x60;
constexpr uint8_t kMifareRead = 0x30;
}  // namespace

void Pn532Hsu::logLine(const char* fmt, ...) {
    char buf[160];
    va_list args;
    va_start(args, fmt);
    vsnprintf(buf, sizeof(buf), fmt, args);
    va_end(args);
    Serial.println(buf);
    if (logCb_) {
        logCb_(buf);
    }
}

bool Pn532Hsu::readByteTimeout(uint8_t& outByte, uint32_t deadlineMs) {
    while (static_cast<int32_t>(millis() - deadlineMs) < 0) {
        if (!transport_.isConnected()) return false;
        if (transport_.available() > 0) {
            int b = transport_.readByte();
            if (b >= 0) {
                outByte = static_cast<uint8_t>(b);
                return true;
            }
        }
        delay(2);
    }
    return false;
}

bool Pn532Hsu::waitForAck(uint32_t deadlineMs) {
    uint8_t prev = 0xFF;
    uint8_t cur = 0xFF;
    while (readByteTimeout(cur, deadlineMs)) {
        if (prev == 0x00 && cur == 0xFF) {
            uint8_t len = 0, lcs = 0, post = 0;
            if (!readByteTimeout(len, deadlineMs)) return false;
            if (!readByteTimeout(lcs, deadlineMs)) return false;
            if (len == 0x00 && lcs == 0xFF) {
                readByteTimeout(post, deadlineMs);  // 0x00 postamble
                return true;
            }
            if (len == 0xFF && lcs == 0x00) {
                readByteTimeout(post, deadlineMs);
                logLine("[PN532] Received NACK");
                return false;
            }
        }
        prev = cur;
    }
    return false;
}

bool Pn532Hsu::waitForFrame(uint8_t expectedCmdResp,
                            uint8_t* outData,
                            size_t& outLen,
                            size_t maxOutLen,
                            uint32_t deadlineMs) {
    uint8_t prev = 0xFF;
    uint8_t cur = 0xFF;

    while (readByteTimeout(cur, deadlineMs)) {
        if (!(prev == 0x00 && cur == 0xFF)) {
            prev = cur;
            continue;
        }

        uint8_t len = 0, lcs = 0;
        if (!readByteTimeout(len, deadlineMs) || !readByteTimeout(lcs, deadlineMs)) {
            return false;
        }

        // Ignore unexpected ACK/NACK frames if they slip in
        if (len == 0x00 && lcs == 0xFF) {
            uint8_t post = 0;
            readByteTimeout(post, deadlineMs);
            prev = 0xFF;
            continue;
        }

        uint16_t frameLen = len;
        if (len == 0xFF && lcs == 0xFF) {
            uint8_t lenM = 0, lenL = 0, extLcs = 0;
            if (!readByteTimeout(lenM, deadlineMs) ||
                !readByteTimeout(lenL, deadlineMs) ||
                !readByteTimeout(extLcs, deadlineMs)) {
                return false;
            }
            if (((lenM + lenL + extLcs) & 0xFF) != 0) {
                prev = 0xFF;
                continue;
            }
            frameLen = (static_cast<uint16_t>(lenM) << 8) | lenL;
        } else {
            if (((len + lcs) & 0xFF) != 0) {
                prev = 0xFF;
                continue;
            }
        }

        if (frameLen < 2 || frameLen > 265) {
            // Drain or resync
            prev = 0xFF;
            continue;
        }

        uint8_t body[266];
        uint8_t sum = 0;
        bool readOk = true;
        for (uint16_t i = 0; i < frameLen; ++i) {
            if (!readByteTimeout(body[i], deadlineMs)) {
                readOk = false;
                break;
            }
            sum = static_cast<uint8_t>(sum + body[i]);
        }
        if (!readOk) return false;

        uint8_t dcs = 0, post = 0;
        if (!readByteTimeout(dcs, deadlineMs)) return false;
        readByteTimeout(post, deadlineMs);

        if (((sum + dcs) & 0xFF) != 0) {
            logLine("[PN532] Checksum mismatch");
            return false;
        }

        if (body[0] == 0x7F) {
            logLine("[PN532] Syntax error frame");
            return false;
        }

        if (body[0] != kPn532PnToHost || body[1] != expectedCmdResp) {
            logLine("[PN532] Unexpected frame TFI=0x%02X CMD=0x%02X", body[0], body[1]);
            return false;
        }

        size_t payloadLen = frameLen - 2;
        if (payloadLen > maxOutLen) {
            payloadLen = maxOutLen;
        }
        if (payloadLen > 0 && outData) {
            memcpy(outData, body + 2, payloadLen);
        }
        outLen = payloadLen;
        return true;
    }
    return false;
}

bool Pn532Hsu::sendCommandAndWaitResponse(uint8_t cmd,
                                          const uint8_t* params,
                                          size_t paramLen,
                                          uint8_t* respBuf,
                                          size_t& respLen,
                                          size_t maxRespLen,
                                          uint32_t timeoutMs) {
    if (!transport_.isConnected()) return false;
    if (paramLen > 250) return false;

    uint8_t frame[265];
    size_t idx = 0;
    uint8_t len = static_cast<uint8_t>(2 + paramLen);  // TFI + CMD + params
    uint8_t lcs = static_cast<uint8_t>(0x100 - len);

    frame[idx++] = 0x00;
    frame[idx++] = 0x00;
    frame[idx++] = 0xFF;
    frame[idx++] = len;
    frame[idx++] = lcs;
    frame[idx++] = kPn532HostToPn;
    frame[idx++] = cmd;

    uint8_t sum = kPn532HostToPn + cmd;
    for (size_t i = 0; i < paramLen; ++i) {
        frame[idx++] = params[i];
        sum = static_cast<uint8_t>(sum + params[i]);
    }
    frame[idx++] = static_cast<uint8_t>(0x100 - sum);
    frame[idx++] = 0x00;

    transport_.flushRx();
    if (transport_.writeBytes(frame, idx) != idx) {
        logLine("[PN532] Write command 0x%02X failed", cmd);
        return false;
    }

    uint32_t deadline = millis() + timeoutMs;
    if (!waitForAck(deadline)) {
        return false;
    }

    if (!waitForFrame(static_cast<uint8_t>(cmd + 1), respBuf, respLen, maxRespLen, deadline)) {
        return false;
    }
    return true;
}

bool Pn532Hsu::wakeupAndInit() {
    ready_ = false;
    firmwareVersion_ = "";
    if (!transport_.isConnected()) return false;

    // Wake up PN532 from LowVbat/sleep mode over HSU with concatenated wakeup + SAMConfiguration
    static const uint8_t kWakeupSam[28] = {
        0x55, 0x55, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0xFF, 0x05, 0xFB, 0xD4, 0x14, 0x01, 0x14, 0x01, 0x02, 0x00
    };
    const uint8_t samParams[3] = {0x01, 0x14, 0x01};
    uint8_t resp[32];
    size_t respLen = 0;

    bool samOk = false;
    transport_.flushRx();
    if (transport_.writeBytes(kWakeupSam, sizeof(kWakeupSam)) == sizeof(kWakeupSam)) {
        uint32_t deadline = millis() + 500;
        if (waitForAck(deadline) &&
            waitForFrame(static_cast<uint8_t>(kCmdSamConfiguration + 1), resp, respLen, sizeof(resp), deadline)) {
            samOk = true;
        }
    }
    if (!samOk) {
        delay(30);
        if (sendCommandAndWaitResponse(kCmdSamConfiguration, samParams, sizeof(samParams),
                                       resp, respLen, sizeof(resp), 500)) {
            samOk = true;
        }
    }
    if (!samOk) {
        logLine("[PN532] SAMConfiguration failed");
        return false;
    }

    // GetFirmwareVersion
    if (!sendCommandAndWaitResponse(kCmdGetFirmwareVersion, nullptr, 0,
                                    resp, respLen, sizeof(resp), 900) ||
        respLen < 4) {
        logLine("[PN532] GetFirmwareVersion failed");
        return false;
    }

    if (resp[0] != 0x32) {
        logLine("[PN532] Unexpected IC byte: 0x%02X", resp[0]);
        return false;
    }

    char verBuf[32];
    snprintf(verBuf, sizeof(verBuf), "PN532 v%u.%u", resp[1], resp[2]);
    firmwareVersion_ = String(verBuf);
    logLine("[PN532] Handshake OK: %s (Support=0x%02X)", firmwareVersion_.c_str(), resp[3]);

    // Limit passive activation retries so InListPassiveTarget doesn't block forever when no card
    const uint8_t rfParams[4] = {0x05, 0xFF, 0x01, 0x10};
    if (!sendCommandAndWaitResponse(kCmdRfConfiguration, rfParams, sizeof(rfParams),
                                    resp, respLen, sizeof(resp), 700)) {
        logLine("[PN532] Warn: RFConfiguration MxRty failed");
    }

    ready_ = true;
    return true;
}

bool Pn532Hsu::inListPassiveTarget(uint8_t uid[7],
                                   uint8_t& uidLen,
                                   uint16_t& atqa,
                                   uint8_t& sak,
                                   uint32_t timeoutMs) {
    uidLen = 0;
    atqa = 0;
    sak = 0;
    if (!transport_.isConnected()) return false;

    const uint8_t params[2] = {0x01, 0x00};  // 1 target, 106kbps Type A
    uint8_t resp[32];
    size_t respLen = 0;
    if (!sendCommandAndWaitResponse(kCmdInListPassiveTarget, params, sizeof(params),
                                    resp, respLen, sizeof(resp), timeoutMs)) {
        return false;
    }

    if (respLen < 1 || resp[0] == 0x00) {
        return false;
    }

    // resp: [NbTg, Tg, SENS_RES_MSB, SENS_RES_LSB, SEL_RES, NFCIDLen, NFCID...]
    if (respLen < 6) return false;
    atqa = (static_cast<uint16_t>(resp[2]) << 8) | resp[3];
    sak = resp[4];
    uint8_t nfcIdLen = resp[5];
    if (nfcIdLen == 0 || nfcIdLen > 7 || static_cast<size_t>(6 + nfcIdLen) > respLen) {
        return false;
    }
    uidLen = nfcIdLen;
    memcpy(uid, resp + 6, nfcIdLen);
    return true;
}

bool Pn532Hsu::mifareAuthA(uint8_t blockAddr, const uint8_t keyA[6], const uint8_t uid4[4]) {
    uint8_t params[13];
    params[0] = 0x01;          // Tg = 1
    params[1] = kMifareAuthA;  // Auth Key A
    params[2] = blockAddr;
    memcpy(params + 3, keyA, 6);
    memcpy(params + 9, uid4, 4);

    uint8_t resp[16];
    size_t respLen = 0;
    if (!sendCommandAndWaitResponse(kCmdInDataExchange, params, sizeof(params),
                                    resp, respLen, sizeof(resp), 600)) {
        return false;
    }
    return respLen >= 1 && resp[0] == 0x00;
}

bool Pn532Hsu::mifareReadBlock(uint8_t blockAddr, uint8_t out16[16]) {
    const uint8_t params[3] = {0x01, kMifareRead, blockAddr};
    uint8_t resp[24];
    size_t respLen = 0;
    if (!sendCommandAndWaitResponse(kCmdInDataExchange, params, sizeof(params),
                                    resp, respLen, sizeof(resp), 600)) {
        return false;
    }
    if (respLen < 17 || resp[0] != 0x00) {
        return false;
    }
    memcpy(out16, resp + 1, 16);
    return true;
}

ReadStatus Pn532Hsu::readSelectedTarget(const uint8_t uid[7],
                                          uint8_t uidLen,
                                          uint16_t atqa,
                                          uint8_t sak,
                                          FilamentInfo& out,
                                          StatusCb progressCb) {
    out = FilamentInfo{};
    out.uidHex = bytesToHexStr(uid, uidLen);

    if (uidLen == 4 && (sak & 0x08)) {
        // MIFARE Classic 1K (Bambu Lab tags)
        if (progressCb) progressCb("派生 Bambu 密钥...");
        uint8_t keyA[16][6];
        bambuDeriveKeys(uid, keyA);

        uint8_t blocks[17][16] = {};
        bool blockValid[17] = {};
        memcpy(blocks[0], uid, 4);
        blockValid[0] = true;

        auto reselectSameCard = [&]() -> bool {
            uint8_t reUid[7] = {};
            uint8_t reLen = 0;
            uint16_t reAtqa = 0;
            uint8_t reSak = 0;
            return inListPassiveTarget(reUid, reLen, reAtqa, reSak, 350) &&
                   reLen == 4 &&
                   memcmp(reUid, uid, 4) == 0;
        };

        auto readSectorWithRetry = [&](uint8_t sector, const uint8_t* blkList, size_t blkCount, bool cardAlreadySelected) -> bool {
            bool everAuthed = false;
            for (int attempt = 0; attempt < 3; ++attempt) {
                if (attempt > 0 || !cardAlreadySelected) {
                    delay(15);
                    if (!reselectSameCard()) {
                        continue;
                    }
                }
                cardAlreadySelected = false;
                if (!mifareAuthA(static_cast<uint8_t>(sector * 4), keyA[sector], uid)) {
                    continue;
                }
                everAuthed = true;
                bool allOk = true;
                for (size_t i = 0; i < blkCount; ++i) {
                    uint8_t b = blkList[i];
                    if (!blockValid[b]) {
                        blockValid[b] = mifareReadBlock(b, blocks[b]);
                    }
                    if (!blockValid[b]) {
                        allOk = false;
                    }
                }
                if (allOk) {
                    return true;
                }
            }
            return everAuthed;
        };

        // Read core Bambu sectors 0..4 with per-sector retry & re-selection
        if (progressCb) progressCb("读取扇区 0/4...");
        static const uint8_t kSec0Blks[] = {1, 2};
        bool sec0Ok = readSectorWithRetry(0, kSec0Blks, sizeof(kSec0Blks), true);
        if (sec0Ok) {
            if (progressCb) progressCb("读取扇区 1/4...");
            static const uint8_t kSec1Blks[] = {4, 5, 6};
            bool sec1All = blockValid[1] && blockValid[2];
            readSectorWithRetry(1, kSec1Blks, sizeof(kSec1Blks), sec1All);

            if (progressCb) progressCb("读取扇区 2 (UUID)...");
            static const uint8_t kSec2Blks[] = {8, 9, 10};
            bool sec2Active = blockValid[4] && blockValid[5] && blockValid[6];
            readSectorWithRetry(2, kSec2Blks, sizeof(kSec2Blks), sec2Active);

            if (progressCb) progressCb("读取扇区 3..4...");
            static const uint8_t kSec3Blks[] = {12, 14};
            bool sec3Active = blockValid[8] && blockValid[9] && blockValid[10];
            readSectorWithRetry(3, kSec3Blks, sizeof(kSec3Blks), sec3Active);

            static const uint8_t kSec4Blks[] = {16};
            bool sec4Active = blockValid[12] && blockValid[14];
            readSectorWithRetry(4, kSec4Blks, sizeof(kSec4Blks), sec4Active);

            if (parseBambuBlocks(uid, blocks, blockValid, out)) {
                if (out.trayUuid.isEmpty()) {
                    out.extraNote = "UUID(块9)未读全，请贴紧重读";
                }
                String blkSummary;
                static const uint8_t kTracked[] = {1, 2, 4, 5, 6, 8, 9, 10, 12, 14, 16};
                for (uint8_t b : kTracked) {
                    if (blockValid[b]) {
                        if (blkSummary.length() > 0) blkSummary += ",";
                        blkSummary += String(b);
                    }
                }
                logLine("[PN532] Bambu tag parsed: %s (%s) UUID=%s [blocks=%s]",
                        out.detailedType.c_str(),
                        formatRgbHex(out.colorRGBA1).c_str(),
                        out.trayUuid.length() ? out.trayUuid.c_str() : "MISSING",
                        blkSummary.c_str());
                return READ_OK;
            }
        }

        // Fallback: re-activate card (failed auth halts card) and try factory default key
        if (progressCb) progressCb("尝试默认密钥...");
        uint8_t reUid[7];
        uint8_t reLen = 0;
        uint16_t reAtqa = 0;
        uint8_t reSak = 0;
        bool defaultAuthOk = false;
        if (inListPassiveTarget(reUid, reLen, reAtqa, reSak, 500) && reLen == 4) {
            const uint8_t defaultKey[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
            defaultAuthOk = mifareAuthA(0, defaultKey, reUid);
        }

        out.valid = true;
        out.sourceType = "MIFARE Tag";
        out.filamentType = "MIFARE 1K";
        out.detailedType = defaultAuthOk ? "非拓竹 MIFARE 1K" : "加密 MIFARE 1K";
        out.colorRGBA1 = 0x888888FF;
        out.extraNote = defaultAuthOk
                            ? "默认密钥 FFFFFFFFFFFF 认证通过，非 Bambu 耗材"
                            : "Bambu 密钥与默认密钥均未认证通过";
        logLine("[PN532] Non-Bambu MIFARE 1K UID=%s (defaultKey=%d)",
                out.uidHex.c_str(), defaultAuthOk ? 1 : 0);
        return READ_OK;
    }

    if (sak == 0x00) {
        // NTAG21x / Ultralight (Type 2 Tag)
        if (progressCb) progressCb("读取 NTAG 数据页...");
        uint8_t mem[144] = {};
        size_t memLen = 0;
        for (uint8_t page = 4; page <= 36; page += 4) {
            uint8_t buf16[16];
            if (!mifareReadBlock(page, buf16)) {
                break;
            }
            memcpy(mem + memLen, buf16, 16);
            memLen += 16;
        }
        parseNtagNdef(uid, uidLen, mem, memLen, out);
        logLine("[PN532] NTAG parsed: %s (%u bytes)", out.detailedType.c_str(), (unsigned)memLen);
        return READ_OK;
    }

    // Generic ISO14443A card
    out.valid = true;
    out.sourceType = "ISO14443A";
    out.filamentType = "NFC Card";
    out.detailedType = "ISO14443A 标签";
    out.colorRGBA1 = 0x4EA8DEFF;
    char note[64];
    snprintf(note, sizeof(note), "ATQA=0x%04X SAK=0x%02X", atqa, sak);
    out.extraNote = String(note);
    return READ_OK;
}

ReadStatus Pn532Hsu::readFilament(FilamentInfo& out, StatusCb progressCb) {
    if (!transport_.isConnected()) {
        return READ_NOT_CONNECTED;
    }
    if (!ready_) {
        if (progressCb) progressCb("正在握手 PN532...");
        if (!wakeupAndInit()) {
            return READ_COMM_ERROR;
        }
    }

    if (progressCb) progressCb("正在寻卡...");
    uint8_t uid[7] = {};
    uint8_t uidLen = 0;
    uint16_t atqa = 0;
    uint8_t sak = 0;

    if (!inListPassiveTarget(uid, uidLen, atqa, sak, 600)) {
        return READ_NO_CARD;
    }

    return readSelectedTarget(uid, uidLen, atqa, sak, out, progressCb);
}
