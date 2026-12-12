#pragma once

#include <stddef.h>
#include <stdint.h>

class IPn532Transport {
public:
    virtual ~IPn532Transport() = default;

    virtual bool isConnected() = 0;
    virtual size_t writeBytes(const uint8_t* data, size_t len) = 0;
    virtual int available() = 0;
    virtual int readByte() = 0;
    virtual void flushRx() = 0;
};
