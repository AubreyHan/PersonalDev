#pragma once

#include <Arduino.h>
#include <stddef.h>
#include <stdint.h>

/**
 * @brief Parsed filament spool / NFC tag metadata.
 */
struct FilamentInfo {
    bool valid = false;
    bool coreBlocksComplete = false;
    String sourceType;       // "Bambu RFID", "OpenSpool NFC", "NDEF Tag", "MIFARE Tag", "Demo Bambu"
    String uidHex;
    String trayUuid;         // Block 9 (16 bytes -> 32-char uppercase hex)
    String filamentType;     // e.g. "PLA", "PETG"
    String detailedType;     // e.g. "PLA Basic", "PETG HF"
    String materialId;       // Block 1 [8..15], e.g. "GFA00"
    String variantId;        // Block 1 [0..7]
    String colorName;        // Resolved official Chinese color name
    uint8_t colorCount = 1;  // 1 or 2
    uint32_t colorRGBA1 = 0x00AE42FF;
    uint32_t colorRGBA2 = 0x00000000;
    uint16_t spoolWeightG = 0;
    float filamentDiameterMm = 0.0f;
    uint16_t dryingTempC = 0;
    uint16_t dryingTimeH = 0;
    uint16_t bedTempType = 0;
    uint16_t bedTempC = 0;
    uint16_t maxHotendC = 0;
    uint16_t minHotendC = 0;
    float nozzleDiameterMm = 0.0f;
    float spoolWidthMm = 0.0f;
    String productionDate;
    uint16_t filamentLengthM = 0;
    String extraNote;
};

/**
 * @brief Derive all 16 MIFARE Classic Key A keys for a Bambu Lab RFID tag UID.
 * @param uid4 4-byte card UID.
 * @param keyA Output array of 16 6-byte sector keys.
 * @return true on success.
 */
bool bambuDeriveKeys(const uint8_t uid4[4], uint8_t keyA[16][6]);

/**
 * @brief Verify HKDF-SHA256 implementation against known Bambu golden vectors.
 * @return true if all test vectors match.
 */
bool bambuSelfTest();

/**
 * @brief Parse raw MIFARE Classic blocks (0..16) from a Bambu filament tag.
 */
bool parseBambuBlocks(const uint8_t uid4[4],
                      const uint8_t blocks[17][16],
                      const bool blockValid[17],
                      FilamentInfo& out);

/**
 * @brief Parse NTAG21x / Type 2 tag memory (starting from user page 4).
 */
bool parseNtagNdef(const uint8_t* uid,
                   uint8_t uidLen,
                   const uint8_t* mem,
                   size_t memLen,
                   FilamentInfo& out);

/**
 * @brief Build one of the 3 built-in real-format Bambu demo tags and decode it.
 */
bool buildDemoFilament(uint8_t idx, FilamentInfo& out);

/**
 * @brief Format a 32-bit RGBA color as "#RRGGBB".
 */
String formatRgbHex(uint32_t rgba);

/**
 * @brief Format a 32-bit RGBA color as "RRGGBBAA".
 */
String formatRgbaHex(uint32_t rgba);

/**
 * @brief Format UID bytes as space-free uppercase hex string.
 */
String bytesToHexStr(const uint8_t* data, size_t len);

/**
 * @brief Serialize FilamentInfo as compact JSON string.
 */
String filamentToJson(const FilamentInfo& info);
