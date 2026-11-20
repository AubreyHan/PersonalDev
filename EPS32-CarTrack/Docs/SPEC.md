# 详细技术规范与数据契约 (SPEC) - M5Track-Tab5

---

## 1. 核心数据模型 (Data Models)

### 1.1 GNSS 实时定位数据模型 (`GnssData`)
```cpp
#pragma once
#include <Arduino.h>

enum GnssFixType : uint8_t {
    FIX_NONE      = 0, // 未定位
    FIX_DEAD_REC  = 1, // 纯惯性推算
    FIX_2D        = 2, // 2D 平面定位
    FIX_3D        = 3, // 3D 立体定位
    FIX_GNSS_DR   = 4, // 组合导航
    FIX_TIME_ONLY = 5  // 仅授时
};

struct SatInfo {
    uint8_t gnssId;    // 0: GPS, 1: SBAS, 2: Galileo, 3: BeiDou, 5: QZSS, 6: GLONASS
    uint8_t svId;      // 卫星编号
    uint8_t cno;       // 载噪比 (dBHz, 0~63)
    int8_t  elev;      // 仰角 (度, -90~90)
    int16_t azim;      // 方位角 (度, 0~360)
    bool    used;      // 是否参与当前定位解算
};

struct GnssData {
    bool        isValid;        // 定位是否有效
    GnssFixType fixType;        // 定位类型 (>= FIX_3D 视为可信)
    int32_t     latE7;          // 纬度 (度 * 1e7)
    int32_t     lonE7;          // 经度 (度 * 1e7)
    double      latitude;       // 纬度 (度, 浮点)
    double      longitude;      // 经度 (度, 浮点)
    float       altitudeMeters; // 海拔高度 (米)
    float       speedKmh;       // 地面航速 (km/h)
    float       headingDeg;     // 地面航向角 (0.0~359.9 度, 0为正北)
    float       hdop;           // 水平精度衰减因子 (越低越好, < 1.5 极佳)
    float       pdop;           // 空间精度衰减因子
    uint8_t     numSats;        // 参与解算的总卫星数
    uint8_t     numBdsSats;     // 北斗卫星数
    uint8_t     numGpsSats;     // GPS 卫星数
    uint8_t     numGloSats;     // GLONASS 卫星数
    uint8_t     numGalSats;     // Galileo 卫星数
    
    // 盲区惯性推算 (Dead Reckoning) 与特长隧道约束
    bool        isDeadReckoning; // 当前是否处于 6 轴 IMU 盲区推测状态
    uint32_t    drDurationSec;   // 处于推测状态的累计秒数
    bool        isInTunnel;      // 是否正处于特长隧道轴线约束模式
    char        tunnelName[24];  // 当前隧道名称 (如 "天山胜利隧道")
    float       tunnelProgressKm;// 隧道内已行进距离 (km)
    float       tunnelLengthKm;  // 隧道设计全长 (km)
    
    // 射频与硬件诊断 (UBX-MON-RF)
    uint8_t     jammingState;    // 0: 未知/未启用(UNKNOWN), 1: 正常(OK), 2: 警告(WARN, 可维持定位), 3: 严重射频干扰(CRIT, 无法可靠定位; 需启用 CFG-ITFM-ENABLE)
    uint8_t     antennaStatus;   // 0: INIT/OFF, 1: DONTKNOW, 2: 正常(OK), 3: 天线短路(SHORT), 4: 天线开路/未插紧(OPEN)
    uint16_t    rfNoiseLevel;    // 射频底噪 (noisePerMS)
    
    // UTC 纳秒级精准时间
    uint16_t    year;
    uint8_t     month;
    uint8_t     day;
    uint8_t     hour;
    uint8_t     minute;
    uint8_t     second;
    uint16_t    millisecond;
    
    // 卫星信噪比列表 (最多缓存 32 颗活跃卫星)
    uint8_t     activeSatCount;
    SatInfo     sats[32];
};
```

### 1.2 特长公路隧道模型 (`TunnelInfo`)
```cpp
struct TunnelWaypoint {
    int32_t latE7; // 经纬度 * 1e7
    int32_t lonE7;
};

struct TunnelInfo {
    const char*    name;             // 隧道名称 (如 "天山胜利隧道")
    int32_t        entryLatE7;       // 入口经度 * 1e7
    int32_t        entryLonE7;       // 入口纬度 * 1e7
    int32_t        exitLatE7;        // 出口经度 * 1e7
    int32_t        exitLonE7;        // 出口纬度 * 1e7
    float          entryBearingDeg;  // 入口基准航向角 (0~360度)
    float          lengthMeters;     // 隧道全长 (米)
    uint8_t        waypointCount;    // 关键拐点数 (2~8点)
    const TunnelWaypoint* waypoints; // 轴线折线点
};
```

### 1.3 行程统计模型 (`TripStats`)
```cpp
struct HistoryBuffer {
    static constexpr size_t CAPACITY = 120; // 30秒采样1次，120个点覆盖 60 分钟 (1小时)
    float    samples[CAPACITY];
    uint16_t head;
    uint16_t count;

    void push(float val) {
        samples[head] = val;
        head = (head + 1) % CAPACITY;
        if (count < CAPACITY) count++;
    }

    void reset() {
        head = 0;
        count = 0;
    }
};

struct TripStats {
    float    tripDistanceKm;   // 本次行程总里程 (km)
    uint32_t movingDurationSec;// 车速 > 1.8km/h 的纯行驶用时 (秒)
    uint32_t idleDurationSec;  // 车辆静止怠速用时 (秒)
    float    maxSpeedKmh;      // 本次行程最高车速 (km/h, 暖橙/红色高光)
    float    avgSpeedKmh;      // 本次行程平均车速 (km/h)
    float    currentAltitudeM; // 当前海拔高度 (米)
    float    maxAltitudeM;     // 本次行程最高海拔 (米)
    float    minAltitudeM;     // 本次行程最低海拔 (米)
    float    cumulativeClimbM; // 本次累计爬升高度 (米)
    float    verticalSpeedMps; // 实时垂直升降速度 (m/s)
    
    // G-Force 赛车级极值记忆
    float    maxLateralG;      // 本次最大横向转弯离心 G
    float    maxLongitudinalG; // 本次最大纵向推背/制动 G
    
    // 过去 1 小时历史采样环形缓冲区 (覆盖 1050px 宽幅发光折线图)
    HistoryBuffer altitudeHistory;
    HistoryBuffer speedHistory;
};
```

### 1.4 全链路行程重置广播契约 (`FullTripResetPayload`)
```cpp
struct FullTripResetPayload {
    uint32_t timestampUtc;     // 重置时刻 UTC 时间戳
    double   newStartLatitude; // 重置时刻当前车位纬度 (作为 Page 4 矢量轨迹新起点)
    double   newStartLongitude;// 重置时刻当前车位经度
    float    currentAltitudeM; // 当前海拔 (作为 Page 2 极值新起点)
    float    currentSpeedKmh;  // 当前车速
};

namespace TripResetConfig {
    // Page 1 仪表盘右下角 TRIP 卡片大触控热区 (1280x720 视口坐标)
    constexpr int16_t  HITBOX_TRIP_X      = 740;
    constexpr int16_t  HITBOX_TRIP_Y      = 460;
    constexpr int16_t  HITBOX_TRIP_W      = 500;
    constexpr int16_t  HITBOX_TRIP_H      = 220;
    constexpr uint32_t LONG_PRESS_MS      = 2000; // 长按 2.0 秒触发清零
    constexpr uint32_t AUDIO_FEEDBACK_MS = 120; // 板载 ES8388+NS4150B 扬声器确认音时长 (Tab5 无内置振动马达)
}

// 左侧常驻 Dock 触控功能枚举 (解耦无冲突设计)
enum DockTouchAction : uint8_t {
    DOCK_ACTION_NONE    = 0,
    DOCK_ACTION_HOME    = 1, // 点击 🏠 仪表: 秒级返回 Page 1 核心仪表盘
    DOCK_ACTION_TIME    = 2, // 点击 14:35 时钟: 秒级跳转至 Page 7 世界时钟
    DOCK_ACTION_GNSS    = 3, // 点击 🛰️ 18 定位: 秒级跳转至 GPS 详情
    DOCK_ACTION_WIFI    = 4, // 点击 📶 热点: 秒级跳转至 Wi-Fi 配网管理
    DOCK_ACTION_BATTERY = 5, // 点击 🔋 95% 电源: 查看 INA226 实时功耗与电量
    DOCK_ACTION_WEATHER = 6, // 点击 ☀️ 24℃ 气象: 秒级跳转至 Page 6 天气预报
    DOCK_ACTION_TOOLS   = 7  // 点击 ⚙️ 工具: 秒级跳转至 Page 8 系统工具箱
};

// -----------------------------------------------------------------------------
// I2C 硬件外设物理总线正交地址分配表 (Tab5 + Module GNSS)
// -----------------------------------------------------------------------------
// 0x10: ES8388 (Tab5 主总线 SYS_I2C 音频解码芯片 — 严禁写入地磁寄存器！
//       注：M135 板载 BMM150 地磁计亦为 0x10，挂于 M135 BMI270 二级 AUX 总线且因 MagSafe 永久软件旁路)
// 0x32: RX8130CE (Tab5 主板板载硬件实时时钟 RTC，带 70000uF 超级电容)
// 0x40: ES7210 (Tab5 主总线 SYS_I2C 四通道麦克风 AEC ADC — 严禁写入 INA226 寄存器！)
// 0x41: INA226 (Tab5 主板板载高精度电流/电压/功率计，5mΩ 分流电阻)
// 0x43 / 0x44: PI4IOE5V6408-1 / -2 (Tab5 IO 扩展芯片，管理 EXT5V_EN / WLAN_PWR_EN / CHG_STAT 等)
// 0x68: BMI270 Master (Tab5 主板板载 6 轴主 IMU 姿态传感器 - 直连 P4 RTC 唤醒)
// 0x69: BMI270 Slave  (Module GNSS 板载副 IMU - 出厂默认 0x68，堆叠前须彻底断电将板载 SW4 拨至 0x69，严禁带电拨码；未检出时降级单 IMU 并提示)
// 0x76: BMP280 (Module GNSS 板载高精度气压计传感器)
// 注: Tab5 主板无内置振动马达、无内置环境光传感器
// -----------------------------------------------------------------------------

namespace Viewport {
    constexpr int16_t SCREEN_W   = 1280;
    constexpr int16_t SCREEN_H   = 720;
    
    // 左侧 160px 常驻触控侧边栏 (Left Dock)
    constexpr int16_t DOCK_X             = 0;
    constexpr int16_t DOCK_Y             = 0;
    constexpr int16_t DOCK_W             = 160;
    constexpr int16_t DOCK_H             = 720;
    
    // 侧边栏 7 大垂直触控功能热区
    constexpr int16_t DOCK_HOME_Y        = 0;
    constexpr int16_t DOCK_HOME_H        = 90;
    constexpr int16_t DOCK_TIME_Y        = 90;
    constexpr int16_t DOCK_TIME_H        = 110;
    constexpr int16_t DOCK_GNSS_Y        = 200;
    constexpr int16_t DOCK_GNSS_H        = 105;
    constexpr int16_t DOCK_WIFI_Y        = 305;
    constexpr int16_t DOCK_WIFI_H        = 105;
    constexpr int16_t DOCK_BATTERY_Y     = 410;
    constexpr int16_t DOCK_BATTERY_H     = 105;
    constexpr int16_t DOCK_WEATHER_Y     = 515;
    constexpr int16_t DOCK_WEATHER_H     = 105;
    constexpr int16_t DOCK_TOOLS_Y       = 620;
    constexpr int16_t DOCK_TOOLS_H       = 100;
    
    // 右侧全高主内容安全视口 (Main Content Safe Area)
    constexpr int16_t SAFE_X     = 160;
    constexpr int16_t SAFE_Y     = 0;
    constexpr int16_t SAFE_W     = 1120;
    constexpr int16_t SAFE_H     = 720; // 纵向全高 720px
    
    // 悬浮式底部指示器 (Floating OSD Overlay)
    constexpr int16_t  INDICATOR_OSD_Y        = 690;
    constexpr int16_t  INDICATOR_OSD_H        = 20;
    constexpr uint32_t INDICATOR_AUTO_HIDE_MS = 3000; // 3 秒无交互自动彻底隐藏
}

// Tab5 板载 INA226 高精度功耗/电压/电流监测配置
namespace Ina226Config {
    constexpr uint8_t  I2C_ADDR           = 0x41;   // Tab5 板载 INA226 物理地址 (严禁写 0x40 [ES7210])
    constexpr float    SHUNT_RESISTOR_OHM = 0.005f; // 5 毫欧精密分流采样电阻 (R_shunt)
    constexpr uint32_t SAMPLE_INTERVAL_MS = 500;   // 500ms (2Hz) 刷新一次功率与电流
    
    // INA226 内部寄存器地址映射
    constexpr uint8_t  REG_CONFIG         = 0x00;   // 配置寄存器
    constexpr uint8_t  REG_SHUNTVOLTAGE   = 0x01;   // 分流电压寄存器 (2.5 uV/LSB)
    constexpr uint8_t  REG_BUSVOLTAGE     = 0x02;   // 总线电压寄存器 (1.25 mV/LSB)
    constexpr uint8_t  REG_POWER          = 0x03;   // 功率寄存器 (25 * Current_LSB = 2.5 mW/LSB)
    constexpr uint8_t  REG_CURRENT        = 0x04;   // 电流寄存器 (Current_LSB = 0.1 mA/LSB)
    constexpr uint8_t  REG_CALIBRATION    = 0x05;   // 校准寄存器
    constexpr uint8_t  REG_MANUF_ID       = 0xFE;   // 制造商 ID (固定 0x5449)
    constexpr uint8_t  REG_DIE_ID         = 0xFF;   // 芯片 ID (固定 0x2260)
    
    // CAL = trunc(0.00512 / (Current_LSB * R_shunt)) = trunc(0.00512 / (0.0001 * 0.005)) = 10240 (0x2800)
    constexpr uint16_t CALIBRATION_VAL    = 10240;  // 0x2800
    constexpr float    CURRENT_LSB_MA     = 0.1f;   // 0.1 mA / bit
    constexpr float    POWER_LSB_MW       = 2.5f;   // 2.5 mW / bit
    constexpr float    BUS_VOLT_LSB_MV    = 1.25f;  // 1.25 mV / bit
    constexpr uint16_t CONFIG_WORD_DEFAULT= 0x4127; // 16次平均采样, 1.1ms 转换周期
}

// NP-F550 (2S 7.4V) 电池组与软件库仑计参数规范
namespace CoulombCounterConfig {
    constexpr float    BATTERY_RATED_MAH      = 2000.0f; // 快拆 NP-F550 标准容量 (2000 mAh)
    constexpr float    CHARGE_EFFICIENCY_ETA  = 0.95f;   // 锂电池充电库仑效率 (95%)
    constexpr float    DISCHARGE_EFFICIENCY   = 1.00f;   // 放电效率因数 (100%)
    constexpr float    STANDSTILL_CURRENT_MA  = 20.0f;   // 静置低电流门限 (|I| < 20mA 触发 OCV 校准)
    constexpr uint32_t STANDSTILL_SETTLE_MS   = 5000;    // 静置平稳维持时间 (5 秒无大动态)
    constexpr float    CUTOFF_VOLTAGE_V       = 6.00f;   // 2串锂电放电截止电压 (0%)
    constexpr float    FULL_VOLTAGE_V         = 8.40f;   // 2串锂电满电浮充上限电压 (100%)
}

// 7.4V (2S) 锂电池 11 节点分段开路电压 (OCV) 查表校准契约
struct OcvLookupPoint {
    uint16_t voltageMv;    // 开路总线电压 (mV)
    uint8_t  socPercent;   // 对应电量百分比 (0 ~ 100%)
};

constexpr OcvLookupPoint OCV_TABLE[11] = {
    { 8400, 100 },
    { 8200,  90 },
    { 8000,  80 },
    { 7800,  70 },
    { 7640,  60 },
    { 7520,  50 },
    { 7400,  40 },
    { 7300,  30 },
    { 7160,  20 },
    { 6900,  10 },
    { 6000,   0 }
};

enum BatteryPowerSource : uint8_t {
    POWER_SOURCE_BATTERY_NPF550 = 0, // NP-F550 电池单独供电 (放电状态, 无外接电源 -> 显红色)
    POWER_SOURCE_EXTERNAL_USB   = 1, // 车载 USB-C / HVIN 外部供电充电中 (有外接电源 -> 显绿色)
    POWER_SOURCE_EXT_NO_BATTERY = 2  // 外部直供但未装载 NP-F550 电池 (有外接电源 -> 显绿色)
};

// 电池与外接供电状态颜色指示契约
namespace PowerColorConfig {
    constexpr uint16_t COLOR_EXTERNAL_POWER_GREEN = 0x07E0; // 有外接电源时显示绿色 (TFT_GREEN / #00FFAA)
    constexpr uint16_t COLOR_BATTERY_ONLY_RED     = 0xF800; // 无外接电源 (纯电池) 时显示红色 (TFT_RED / #FF3B30)
}

struct PowerMonitorData {
    bool               isAvailable;        // INA226 是否在线 (0x41 ACK)
    bool               hasExternalPower;   // 是否接通外接电源 (VBUS > 4.5V 或 Current > 0)
    bool               isCharging;         // 是否处于外部电源充电状态 (Current > +15mA)
    BatteryPowerSource powerSource;        // 供电源类型
    uint16_t           uiDisplayColor;     // 状态颜色: 有外接电源时为绿色，无外接电源时为红色
    float              busVoltageV;        // 实时总线电压 (V, 正常范围 6.0 ~ 8.4V)
    float              shuntVoltageMv;     // 分流电阻压降 (mV)
    float              currentMa;          // 实时瞬态电流 (mA，正值充电，负值放电)
    float              avgCurrentMa;       // 30秒滑动平均电流 (mA，用于平滑预测续航)
    float              powerMw;            // 即时功耗 (mW)
    float              remainingMah;       // 库仑计积分维护的当前剩余容量 (mAh, 0~2000)
    float              batterySocPercent;  // 软件库仑计与 OCV 复合计算的电量百分比 (0~100 %)
    uint16_t           remainingMinutes;   // 结合耗电预测的剩余可用运行分钟数 (充电时为充满倒计时)
};

// 手势识别阈值规范
namespace GestureConfig {
    constexpr int16_t SWIPE_HORIZ_THRESHOLD_PX = 60;  // 左右滑动手势最小位移
    constexpr float   DIRECTION_RATIO          = 1.5f;// 主向位移/副向位移判定比率
}

// 车辆运动唤醒、静止休眠、热管理、安全防分心与存储配额参数规范
namespace MotionPowerConfig {
    constexpr uint32_t HOURLY_SPLIT_POINTS         = 3600;    // 每小时截断生成新文件 (3600点)
    constexpr uint32_t STANDSTILL_TIMEOUT_MS       = 1200000; // 车辆停止移动满 20 分钟 (1200s) 自动结算行程并休眠
    constexpr uint32_t STANDSTILL_STOP_RECORD_MS   = 1200000; // 20 分钟静止自动闭合 GPX 文件 (1200s)
    constexpr uint32_t BATTERY_STANDBY_POWEROFF_MS = 600000;  // 纯电池休眠连续满 10 分钟 (600s) 自动彻底关机
    constexpr float    BATTERY_STANDBY_MIN_SOC     = 15.0f;   // 纯电池休眠时电量 <= 15% 自动彻底关机
    constexpr uint32_t SILENT_ASSESS_WINDOW_MS     = 3000;    // 3 秒静默评估窗口 (防误开机)
    constexpr float    STATIC_VARIANCE_THRESH      = 0.005f;  // 地库无GPS时IMU静止方差门限 (m/s^2)
    constexpr float    SUSTAINED_ACCEL_THRESH      = 0.12f;   // 真实起步持续推背加速度 (G)
    constexpr uint32_t SUSTAINED_ACCEL_MS          = 1500;    // 持续推背时间门限 (ms)
    constexpr uint16_t BATTERY_CAPACITY_MAH        = 2000;    // NP-F550 标准容量 (mAh)
    constexpr float    BATTERY_CHARGE_MAX_TEMP_C   = 55.0f;   // 高温停止充电保护温度 (°C, BMP280读数, 与背部电池有温差)
    constexpr float    BATTERY_CHARGE_RESUME_TEMP  = 45.0f;   // 降温恢复充电温度 (°C)
    constexpr float    THERMAL_DIM_TEMP_C          = 60.0f;   // 极端高温屏幕降亮预警门限 (°C)
    constexpr uint8_t  THERMAL_DIM_BRIGHTNESS      = 100;     // 高温保护最大背光亮度 (<= 100/255)
    
    // TF 卡双条件存储配额与循环覆盖规范 (50% 容量上限 + 200MB 最低剩余保底)
    constexpr float    TRACK_STORAGE_QUOTA_RATIO   = 0.50f;   // 轨迹数据总容量严格限制不超过 TF 卡总容量的 50%
    constexpr float    TRACK_RECOVERY_QUOTA_RATIO  = 0.40f;   // 触发循环清理时成对删除最旧 W/C 轨迹，回退释放至 <= 40%
    constexpr uint32_t MIN_FREE_SPACE_TRIGGER_MB   = 200;     // 整卡可用剩余空间 < 200MB 时同步触发清理
    constexpr uint32_t MIN_FREE_SPACE_RECOVER_MB   = 500;     // 循环清理后整卡可用剩余空间恢复至 >= 500MB
    constexpr float    KINEMATIC_MAX_SPEED_KMH     = 180.0f;  // 动力学最大合理车速突变门限 (km/h)
    constexpr float    KINEMATIC_MAX_ACCEL_G       = 1.2f;    // 动力学最大合理加速度门限 (G)
    
    // MagSafe 强磁免疫航向融合参数规范 (完全旁路地磁计)
    constexpr bool     BYPASS_GEOMAGNETIC_BMM150   = true;    // 屏蔽地磁计，彻底免疫 MagSafe 磁吸环强磁干扰
    constexpr float    STANDSTILL_HEADING_LOCK_KMH = 1.8f;    // 车速 <= 1.8km/h 触发静态航向物理锁死
}

// 固定超速视觉变色与行车安全防分心阈值规范 (不设超速声音蜂鸣)
namespace SafetySpeedConfig {
    constexpr float    SPEED_WARN_YELLOW_KMH       = 95.0f;   // >= 95 km/h 车速数字变竞速黄 (#FFD700)
    constexpr float    SPEED_ALERT_RED_KMH         = 120.0f;  // >= 120 km/h 车速数字变警示红 (#FF3B30)
    constexpr float    DRIVING_SAFETY_LOCK_KMH     = 10.0f;   // > 10 km/h 锁定高风险配置/擦除/OTA操作防驾驶分心
}

// 隧道盲区 DR 纵向防漂移约束参数规范
namespace TunnelDrConfig {
    constexpr float    TUNNEL_DR_MAX_SPEED_KMH     = 120.0f;  // 隧道内无轮速参考时推算速度钳位上限 (km/h)
    constexpr uint32_t TUNNEL_DR_MAX_DURATION_SEC  = 1500;    // 连续无卫星超 25 分钟 (1500s) 挂起 DR 递推防里程暴涨
}

// 双 BMI270 冗余互验与加权均值降噪参数规范 (Option A)
namespace DualImuConfig {
    constexpr uint8_t  I2C_ADDR_MASTER             = 0x68;    // Tab5 主板 Master IMU (RTC 唤醒源)
    constexpr uint8_t  I2C_ADDR_SLAVE              = 0x69;    // Module GNSS Slave IMU (须断电将 M135 板载 SW4 从默认 0x68 拨至 0x69)
    constexpr float    CROSS_CHECK_MAX_GYRO_DIFF   = 0.087f;  // 两芯片 Z 轴角速度最大允许互验偏差 (~5 deg/s)
    constexpr float    CROSS_CHECK_MAX_ACCEL_DIFF  = 0.35f;   // 两芯片纵向加速度最大允许互验偏差 (~0.35 G)
    constexpr uint32_t FAILOVER_TIMEOUT_MS         = 20;      // Master 故障判定与热切换至 Slave 超时门限 (ms)
    constexpr float    DUAL_FUSION_WEIGHT_MASTER   = 0.50f;   // 主 IMU 融合权重 (0.50)
    constexpr float    DUAL_FUSION_WEIGHT_SLAVE    = 0.50f;   // 副 IMU 融合权重 (0.50)
}

struct DualImuStatus {
    bool     masterOnline;         // Tab5 板载 0x68 是否正常响应 ACK
    bool     slaveOnline;          // Module GNSS 0x69 是否正常响应 ACK (false 时降级单 0x68 运行并在 PageInit 提示检查 SW4)
    bool     isDualFused;          // 当前是否处于双芯片均值融合工作模式 (降噪 ~30%)
    bool     failoverActive;       // 是否因 Master 故障切换至单 Slave 工作模式
    bool     crossCheckWarning;    // 交叉互验差值是否超出安全阈值
    float    fusedAccelX;          // 融合后纵向加速度 (m/s^2)
    float    fusedAccelY;          // 融合后横向加速度 (m/s^2)
    float    fusedAccelZ;          // 融合后天向加速度 (m/s^2)
    float    fusedGyroZ;           // 融合后航向角速度 (rad/s, 供航位推测与罗盘使用)
    float    pitchDeg;             // 俯仰角 (车身前后倾斜, 度)
    float    rollDeg;              // 侧倾角 (车身左右倾斜, 度)
};
```

---

## 2. u-blox NEO-M9N 通信与 AGPS 协议规范

### 2.1 串口与协议配置
- **通信接口**：ESP32-P4 UART 首选实机已验证的 **GPIO 51 (Pin 26)** $\leftarrow$ M9N TXD / **GPIO 7 (Pin 15)** $\rightarrow$ M9N RXD，备选自动探测 Port C（GPIO 7/6，Pin 15/16）、GPIO 48/47（Pin 22/23）与 GPIO 38/37（RX0/TX0，Pin 13/14）；注：命中 `{51, 7}` 时 `GPIO 51` 复用为 UART RX（不启用外部 PPS 中断），仅使用其他串口档位时 `GPIO 51` 可作 PPS。
- **初始波特率**：38400 bps（上电初始化后通过 u-blox M9 `UBX-CFG-VALSET` 提升至 115200 bps 以支撑 5Hz/10Hz 高频推送）。
- **启用报文**：
  - `UBX-NAV-PVT` (0x01, 0x07)：高频导航位置、速度、时间综合报文（输出频率 5Hz/10Hz）。
  - `UBX-NAV-SAT` (0x01, 0x35)：1Hz 全星座可视星（仰角/方位角/C/N0/解算状态）报文。
  - `UBX-NAV-DOP` (0x01, 0x04)：1Hz 精度衰减因子（HDOP/VDOP/PDOP）报文。
  - 关闭繁重的 NMEA 文本输出，仅保留纯二进制 UBX 协议以节省 CPU 解析负担。

### 2.2 Wi-Fi 触发的 NTP 时间辅助注入 (`UBX-MGA-INI-TIME_UTC`)
当 Wi-Fi 取得 NTP 授时后，构建该报文下发：
- **Class / ID**：`0x13`, `0x40` (UBX-MGA-INI)。
- **报文负载**：
  - `type` = 0x10 (Time UTC)
  - `version` = 0x00
  - `ref` = 0 (无外置 PPS，直接生效)
  - `leapSecs` = 18 (当前 GPS 闰秒)
  - `year`, `month`, `day`, `hour`, `minute`, `second`
  - `tAccS` (偏移 `16..17`, `U2`) = 0，`reserved` (偏移 `18..19`, `U1[2]`) = 0，`tAccNs` (偏移 `20..23`, `U4`) = 50000000 (假定 NTP 精度 $\pm 50\text{ms}$)
- **效果**：模组立即锁定参考时间，大幅缩窄多普勒频移搜索窗口。

### 2.3 u-blox AssistNow AGPS 星历下载与生命周期演进规范
> [!WARNING]
> **官方生命周期警示（u-blox / Thingstream）**：旧版 AssistNow Online (`GetOnlineData.ashx`) 已于 **2026-05-31** 进入 End of Maintenance & Support（停止维护与支持），旧版开发者 Token 与服务端点将于 **2028-05-31** 彻底停服。本接口仅作为**过渡兼容模式**保留；后续通过 `AgpsProvider` 抽象迁移至新一代 **AssistNow Live Orbits / Predictive Orbits**（支持 M9/M10）。

- **过渡兼容模式端点（Legacy Online）**：
  - 主端点：`https://online-live1.services.u-blox.com/GetOnlineData.ashx`
  - 备选容灾端点：`https://online-live2.services.u-blox.com/GetOnlineData.ashx`
  - 传输安全：必须使用 **HTTPS** 并挂载 **ESP-IDF CA 根证书包**校验（严禁明文 HTTP 与 `setInsecure()`）。
- **请求参数与强制分隔符语法**：
  - 查询参数之间**必须使用英文分号 `;` 分隔**（不可使用 `&`），多值参数内部用英文逗号 `,` 分隔：
  - 示例：`?token=<User_Thingstream_Token>;gnss=gps,bds,glo,gal;datatype=eph,alm,aux;format=mga`
  - 关键参数：`token`、`gnss=gps,bds,glo,gal`、`datatype=eph,alm,aux`、`format=mga`。
- **服务抽象、注入与零报错降级策略 (`AgpsProvider`)**：
  - 通过 `AgpsProvider` 接口解耦过渡旧版（`legacy_online`）与新一代 **AssistNow Live Orbits / Predictive Orbits**（`live_orbits`）；
  - 分块注入：请求成功时以 128~512 字节流式读取 UBX MGA 二进制响应，调用 `myGNSS.pushRawData(buffer, bytesRead)` 写入 NEO-M9N；
  - 零报错降级：当 `agps_token` 为空、返回 HTTP 401/403/410（停服）、TLS 失败、网络超时或断网时，状态机静默保持 `IDLE`（不弹出错误提示、不阻塞搜星），自动回退至 **RX8130CE 硬件 RTC + Wi-Fi NTP `UBX-MGA-INI-TIME_UTC` + NVS 新鲜停泊坐标（$\le 2\text{h}$）+ 45s 无损热启动看门狗**完成快速收敛。

### 2.4 车载环境专项 UBX 配置规范 (In-Cabin UBX-CFG)
- **动态平台模型 (`UBX-CFG-NAV5`)**：
  - `dynModel = 4` (`DYN_MODEL_AUTOMOTIVE`，车载模式，抗 4G 极限加减速)。
  - `fixMode = 3` (Auto 2D/3D)。
- **静止死区锁定 (`staticHoldThresh`)**：
  - `staticHoldThresh = 50` ($0.5\text{ m/s} \approx 1.8\text{ km/h}$)。
  - 触发行为：车速低于门限时，水平航向固定、车速强制报告为 0，经纬度锁止不动。
- **两阶段动态信号质量门限与室内转室外快速重捕获 (`UBX-CFG-NAVSPG` & `UBX-CFG-RST`)**：
  - **阶段 1（未定位搜星态 Acquisition Mode）**：`minElev = 5°`, `cnoThresh = 14 dBHz`，避免刚从室内/地库驶出室外时弱星被一刀切拦截导致无法收敛；
  - **阶段 2（稳定 3D Fix 巡航态 Tracking Mode）**：连续 3D Fix 满 10 秒且卫星数 $\ge 6$ 后，动态切换为 `minElev = 10°`, `cnoThresh = 20 dBHz` 抑制机盖与立交桥多径杂波；一旦失锁立即退回阶段 1；
  - **搜星发散自动无损热启动看门狗 (`UBX-CFG-RST`, `0x06 0x04`)**：未定位持续每满 45 秒，自动下发 `navBbrMask = 0x0000 (Hotstart)` + `resetMode = 0x02 (Controlled GNSS-only software reset)`，清理室内积攒的伪距残差与发散频偏窗口，随后立即重发 `UBX-MGA-INI-TIME_UTC` 与 `UBX-MGA-INI-POS_LLH`。
- **多星系统配置 (`UBX-CFG-GNSS`)**：
  - `GPS (L1C/A)`：启用 (min 8, max 16 追踪通道)
  - `BeiDou (B1I)`：启用 (min 8, max 16 追踪通道)
  - `GLONASS (L1OF)`：启用 (min 6, max 12 追踪通道)
  - `Galileo (E1B/C)`：启用 (min 6, max 12 追踪通道)

### 2.5 复合模块板载 BMP280 气压/高程融合规范
- **硬件通信**：硬件 I2C，7 位从机地址 `0x76`。
- **采样参数**：
  - 温度过采样：`osrs_t = ×2`
  - 气压过采样：`osrs_p = ×16` (超高分辨率模式，噪声降低至 $0.16\text{ Pa} \approx 1.3\text{ cm}$)
  - IIR 滤波时间常数：`filter = 16`
- **高程互补滤波公式**：
  $$H_{\text{baro}} = 44330 \times \left(1.0 - \left(\frac{P}{P_0}\right)^{0.1903}\right)$$
  当 GNSS 处于 3D Fix 且 HDOP $< 1.2$ 时，海平面基准气压动态校准：
  $$P_0(t) = P_0(t-1) + \alpha \cdot \left[ P \cdot \left(1.0 - \frac{H_{\text{GNSS}}}{44330}\right)^{-\frac{1}{0.1903}} - P_0(t-1) \right]$$
  式中增益系数 $\alpha = 0.005$（超低频渐进平滑），彻底融合出分米级平稳高程。

### 2.6 极限工况防御与硬件诊断报文规范 (Edge Case & Diagnostic Protocols)
- **天线回路与射频干扰监测 (`UBX-MON-RF`)**：
  - 轮询周期：每 2 秒下发一次请求查询射频状态。
  - 提取字段：
    - `flags[1:0]` (`jammingState`)：低 2 位表示干扰程度（0=Unknown/未启用，1=OK，2=Warning [有干扰但维持定位]，3=Critical [严重干扰无可靠定位]；需启用 `CFG-ITFM-ENABLE=1`）；
    - `antStatus`：天线供电回路（0=INIT/OFF，1=DONTKNOW，2=OK [正常]，3=SHORT [短路]，4=OPEN [开路/未插紧]）；
    - `noisePerMS`：高频环境噪声本底强度。
- **地库出库极速温启动位置注入 (`UBX-MGA-INI-POS_LLH`)**：
  - 触发条件：开机自检时若从 NVS 中读出有效的上次熄火坐标。
  - Class/ID: `0x13`, `0x40`；
  - 报文结构：
    - `type` = 0x01 (Position LLH)；
    - `lat` = `last_lat_e7`，`lon` = `last_lon_e7`，`alt` = `last_alt_cm`；
    - `posAcc` = 50000 (假定粗位置精度 500 米)。
  - 效果：大幅加速卫星可见性预测与多普勒频偏锁定，将出库冷启从 35s+ 缩短至 10~15s。

---

## 3. GPX 1.1 全维度双坐标系轨迹文件格式规范 (Dual Coordinates: WGS-84 & GCJ-02)

保存在 MicroSD 卡 `/tracks/` 目录中，成对并行生成：
- **WGS-84 原始轨迹**：`W-yyyymmdd-hhmmss.gpx`（直出 GPS 真实坐标）
- **GCJ-02 火星坐标轨迹**：`C-yyyymmdd-hhmmss.gpx`（China 国测局加密转换，国内地图无偏移）

```xml
<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="M5Track-Tab5" 
     xmlns="http://www.topografix.com/GPX/1/1"
     xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
     xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"
     xmlns:m5="http://m5stack.com/xmlschemas/VehicleTrack/v1"
     xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <name>Track 2026-10-30 15:45:00</name>
    <desc>M5Track-Tab5 Vehicle High-Precision Log (1Hz)</desc>
    <time>2026-10-30T07:45:00.000Z</time>
  </metadata>
  <trk>
    <name>M5Tab5 Vehicle Drive</name>
    <trkseg>
      <trkpt lat="31.2304168" lon="121.4737012">
        <!-- 1. 空间与大地三维坐标 (Standard GPX) -->
        <ele>128.45</ele>
        <time>2026-10-30T07:45:00.000Z</time>
        <course>185.3</course>
        <speed>25.8</speed>
        <fix>3d</fix>
        <sat>24</sat>
        <hdop>0.82</hdop>
        <vdop>1.15</vdop>
        <pdop>1.41</pdop>

        <!-- 2. 车载与环境复合扩展数据 (Garmin & M5 Extensions) -->
        <extensions>
          <gpxtpx:TrackPointExtension>
            <gpxtpx:atemp>24.6</gpxtpx:atemp>
          </gpxtpx:TrackPointExtension>
          <m5:pressure_hpa>1012.35</m5:pressure_hpa>
          <m5:sats_bds>10</m5:sats_bds>
          <m5:sats_gps>8</m5:sats_gps>
          <m5:sats_glo>4</m5:sats_glo>
          <m5:sats_gal>2</m5:sats_gal>
          <m5:lateral_g>0.18</m5:lateral_g>
          <m5:long_g>-0.05</m5:long_g>
          <m5:pitch_deg>2.1</m5:pitch_deg>
          <m5:roll_deg>-0.8</m5:roll_deg>
          <m5:road_slope_percent>+3.7</m5:road_slope_percent>
          <m5:is_tunnel>false</m5:is_tunnel>
          <m5:battery_pct>95</m5:battery_pct>
        </extensions>
      </trkpt>
      <!-- 追加持续 1Hz 写入点位 -->
    </trkseg>
  </trk>
</gpx>
```

---

## 4. Web 配网与文件管理 API、安全性及二维码规范 (Captive Portal, STA Portal, WPA2 & HTTPS CA)

系统在配网或离线无线导出时按需开启带有随机 8 位 WPA2 密码的 SoftAP 热点并配合 **DNS Captive Portal (端口 53 全域名解析至 `192.168.4.1`)** 与 **`M5GFX` 原生屏幕双二维码 (`canvas.qrcode()`)**；同时在 STA 连接已知 Wi-Fi 后常驻挂载局域网 IP (80 端口) 管理入口：
- **安全 WPA2 配网模式 (`PageWifiConfig`)**：
  - AP SSID：`M5Track-Setup`，IP：`192.168.4.1`，每次启动随机生成 **8 位 WPA2-PSK 密码**并在屏端明文显示；
  - **二维码 1（扫码一键连 WPA2 热点）**：`WIFI:T:WPA;S:M5Track-Setup;P:<8位随机密码>;;`
  - **二维码 2（网页直达兜底）**：`http://192.168.4.1/setup`（连上热点后手机 Captive Portal 亦会自动弹窗，若系统未自动拉起可扫此二维码直达）；
  - **自动关闭与闭环**：配网成功 3 秒后自动关闭 SoftAP 并返回；若连续 **10 分钟无客户端连接或无 HTTP 活动**，自动销毁热点以保安全与功耗。
- **TF 卡安全文件下载模式 (`ToolTfManager`)**：
  - AP SSID：`M5Track-Share`，IP：`192.168.4.1`，同样每次启动生成 **随机 8 位 WPA2 密码**并在屏端显示（仅在触发“通过 Wi-Fi 下载”时开启，退出菜单或无操作满 **10 分钟** 自动销毁）；
  - **二维码 1（扫码自动连 WPA2 热点）**：`WIFI:T:WPA;S:M5Track-Share;P:<8位随机密码>;;`
  - **二维码 2（扫码直达轨迹下载界面）**：`http://192.168.4.1/tracks`（连上热点后 Captive Portal 也会自动弹出下载页面）。
- **局域网 STA IP 常驻管理入口 (`http://<STA_IP>/`)**：
  - 设备通过 STA 连上已知车载/家庭 Wi-Fi 后，80 端口继续提供局域网管理页面（不开启 DNS 劫持），支持配置 AGPS Token / OneDrive Client ID & Tenant、浏览下载 `W/C` GPX 与 `trips.csv`/`power.log`、更新隧道库及发起固件 OTA 升级。
- **Web 危险操作屏端 30 秒二次确认 & 传输安全**：
  - Web 端调用 `/api/sd/format`、`/api/tracks/delete_all`、`/api/system/factory_reset` 时不得直接执行，须进入屏端确认状态机（`IDLE -> PENDING_CONFIRM [30s 倒计时] -> CONFIRMED / REJECTED / EXPIRED`），仅当车主在设备触摸屏确认后才执行擦除；
  - 所有对外 HTTPS 请求（OneDrive、Open-Meteo、AssistNow）强制挂载 **ESP-IDF CA 根证书包**校验（禁用 `setInsecure()`）。

| 方法 | 路径 | 描述 | 请求格式 | 响应格式 (JSON) |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/` | 配网与管理单页应用 | 无 | HTML5 + CSS (全黑夜视风格，适配移动端) |
| `GET` | `/api/scan` | 扫描周围可用 Wi-Fi | 无 | `{"aps":[{"ssid":"Home","rssi":-55,"auth":3},...]}` |
| `GET` | `/api/saved` | 获取已保存的 Wi-Fi 清单 | 无 | `{"saved":[{"ssid":"Home"},{"ssid":"Car_Hotspot"}]}` |
| `POST` | `/api/connect` | 保存并尝试连接指定网络 | `{"ssid":"...","pwd":"..."}` | `{"success":true,"message":"Connecting..."}` |
| `POST` | `/api/delete` | 删除已保存的指定 Wi-Fi | `{"ssid":"..."}` | `{"success":true}` |
| `GET/POST` | `/api/cloud/config` | 读取/配置 AGPS Token 与 OneDrive Client ID / Tenant | `{"assistNowToken":"...","oneDriveClientId":"...","oneDriveTenant":"common"}` | `{"success":true,"assistNowToken":"...","oneDriveClientId":"...","oneDriveTenant":"common"}` |
| `GET` | `/api/tracks` | 查询 TF 卡内所有 GPX 文件及坐标系属性 | 无 | `{"files":[{"name":"W-20261030-090000.gpx","size":654320,"type":"wgs84","badge":"国际/Google Earth版"},{"name":"C-20261030-090000.gpx","size":654320,"type":"gcj02","badge":"国内/高德/两步路版"}]}` |
| `GET` | `/api/download`| 下载指定轨迹文件或 `trips.csv` / `power.log` | Query: `?file=single/W-20261030-090000.gpx` | 二进制流 / `application/gpx+xml` |
| `POST`| `/api/sd/format`| 请求格式化 TF 卡（须屏端 30s 二次确认） | `{"confirm":true}` | `{"success":true,"pendingConfirm":true,"confirmId":"..."}` |
| `POST`| `/api/tracks/delete_all`| 请求清空全部轨迹（须屏端 30s 二次确认） | `{"confirm":true}` | `{"success":true,"pendingConfirm":true,"confirmId":"..."}` |
| `GET` | `/api/tunnel/info` | 查询片上 Flash 隧道库版本与条目数 | 无 | `{"version":"2026.10","count":82,"source":"LittleFS"}` |
| `POST`| `/api/tunnel/upload`| 上传更新片上 Flash 隧道数据库 | Multipart / Binary | `{"success":true,"count":85,"message":"Tunnel DB Reloaded to PSRAM"}` |
| `POST`| `/api/ota/upload` | 上传固件 `.bin` 写入备用 OTA 分区并重启验证 | Multipart / Binary | `{"success":true,"message":"OTA Verified, Rebooting..."}` |
| `POST`| `/api/system/factory_reset` | 请求恢复出厂设置（须屏端 30s 二次确认，不删 TF 卡） | `{"confirm":true}` | `{"success":true,"pendingConfirm":true,"confirmId":"..."}` |
| `GET` | `/api/system/confirm_status` | 轮询危险操作屏端二次确认状态 | Query: `?id=...` | `{"status":"PENDING\|CONFIRMED\|REJECTED\|EXPIRED","remainSec":24}` |

---

## 5. 片上 Flash 分区表规范 (`partitions.csv` - 16MB NOR Flash)

```csv
# Name,   Type, SubType,  Offset,   Size,     Flags
nvs,      data, nvs,      0x9000,   0x5000,
otadata,  data, ota,      0xe000,   0x2000,
app0,     app,  ota_0,    0x10000,  0x640000,
app1,     app,  ota_1,    0x650000, 0x640000,
littlefs, data, littlefs, 0xc90000, 0x360000,
coredump, data, coredump, 0xff0000, 0x10000,
```
- `littlefs` 分区分配 **3.375MB**（`SubType=littlefs`，`0x360000`），挂载路径 `/littlefs`，并额外配置 64KB `coredump` 分区；
- 隧道数据库文件：`/littlefs/tunnels.bin`；
- 启动时全量读入 32MB PSRAM 内存缓存，运行时零 Flash/TF I/O 耗时。

---

## 6. NVS (Non-Volatile Storage) 与 LittleFS 行程快照规范

使用 ESP32 `Preferences`，Namespace: `"m5track"`：

| Key 名称 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `wifi_count` | `uint8_t` | 0 | 当前已保存的 Wi-Fi 数量 (最大 5 组) |
| `ssid_0` ~ `ssid_4` | `String` | `""` | 各插槽的 Wi-Fi SSID |
| `pwd_0` ~ `pwd_4` | `String` | `""` | 各插槽的 Wi-Fi 密码 |
| `auto_record` | `bool` | `true` | 是否开机/定位后车速 > 3km/h 自动录制 |
| `privacy_pause`| `bool` | `false` | 手动隐私暂停录制状态（不自动跳过休眠，恢复后开启新分段） |
| `tz_offset_min`| `int16_t` | 480 | 时区偏移分钟数 (480 对应 UTC+8，负值对应西区，支持自动经度推算) |
| `screen_bright`| `uint8_t` | 180 | 屏幕背光亮度 (10~255) |
| `auto_bright` | `bool` | `true` | 基于当地 GPS 日出/日落的自动日夜背光开关 |
| `unit_imperial`| `bool` | `false` | UI 公英制显示开关 (`false`: 公制 km/h·km·m·℃；`true`: 英制 mph·mi·ft·℉) |
| `pitch_zero` | `float` | `0.0` | Page 5 一键水平校准后的俯仰零偏角 (°) |
| `roll_zero` | `float` | `0.0` | Page 5 一键水平校准后的侧倾零偏角 (°) |
| `last_lat_e7`  | `int32_t` | 0   | 熄火断电时最后已知有效纬度 (*1e7)，用于地库开机极速温启动 |
| `last_lon_e7`  | `int32_t` | 0   | 熄火断电时最后已知有效经度 (*1e7) |
| `last_alt_cm`  | `int32_t` | 0   | 熄火断电时最后已知海拔高程 (厘米) |
| `rec_trip_mode`| `uint8_t` | 0   | 轨迹分卷记录模式 (0: 单次切卷, 1: 单日归档, 2: 小记专属) |
| `act_trip_view`| `uint8_t` | 0   | 仪表盘当前查看的行程类别 (0: 单次, 1: 单日, 2: 小记) |
| `man_trip_act` | `bool`    | false | 小记行程是否处于活动记录状态 |
| `sub_idx`      | `uint16_t`| 0   | 小记行程总计数器 (1, 2, 3...)，用于 `sub001` 文件命名 |
| `sub_s_idx`    | `uint16_t`| 1   | 本次小记当前 10MB 自动分卷序号 (1, 2, 3...)，用于 `-001` 分卷命名 |
| `last_day_int` | `uint32_t`| 0   | 上次记录的本地日期整数 (YYYYMMDD，用于检测跨天午夜清零) |
| `day_dist`     | `double`  | 0.0 | 当日累计行驶里程 (km) |
| `man_dist`     | `double`  | 0.0 | 小记累计行驶里程 (km) |
| `agps_token`   | `String`  | `""` | u-blox AssistNow Token（过渡兼容旧版 Online，预留迁移 AssistNow Live Orbits） |
| `agps_provider`| `String`  | `"legacy_online"` | AGPS 服务提供方标识：`legacy_online`（过渡兼容）/ `live_orbits`（新一代 AssistNow Live Orbits） |
| `od_client_id` | `String`  | `""` | Microsoft OneDrive Azure App Client ID |
| `od_tenant`    | `String`  | `"common"` | Microsoft Entra Tenant (`common` / `consumers` 等) |
| `od_auto_sync` | `bool`    | `true` | OneDrive 自动云同步开关 |
| `od_ref_tok`   | `String`  | `""` | OneDrive OAuth 2.0 长期 Refresh Token |
| `od_email`     | `String`  | `""` | 已绑定 Microsoft 账号邮箱 |

### 6.1 单日 (`DAY`) 与小记 (`SUB`) 全量统计快照与轨迹恢复契约 (`/littlefs/trip_state.json`)
为彻底避免断电重启导致跨段统计失真，系统每 **60 秒**及在启停小记、跨天、进入休眠前将 `TRIP_DAILY` 与 `TRIP_MANUAL` 的全量统计快照原子写入 `/littlefs/trip_state.json`（临时写 `.tmp` 后重命名）：
- **持久化字段**：`startTimestampUtc`、`startLatitude`、`startLongitude`、`hasStartAnchor`、`tripDistanceKm`、`movingDurationSec`、`idleDurationSec`、`highwayMovingSec`、`urbanMovingSec`、`slowMovingSec`、`maxSpeedKmh`、`avgSpeedKmh`、`maxAltitudeM`、`minAltitudeM`、`cumulativeClimbM`、`cumulativeDescentM`、`maxLateralG`、`maxLongitudinalG`、`localDayYmd`、`manualSubIndex`。
- **重启轨迹恢复流程**：开机挂载 LittleFS 与 TF 卡后，若当天 `localDayYmd` 匹配（`DAY`）或 `manualTripActive == true`（`SUB`），立即载入快照全量统计字段，并分别从 `/tracks/daily/W-Day-YYYYMMDD.gpx` 与 `/tracks/sub/W-subXXX-*.gpx` 抽稀读取历史 `<trkpt>` 坐标回填至 PSRAM 预览缓冲区（最多 2048 点），确保重启后 Page 4 轨迹连续完整不丢失起点。

---

## 7. TF 卡系统事件与开关机日志规范 (Power Event FIFO Log Specification)

### 7.1 文件路径与尺寸契约
- **目标文件**：`/tracks/power.log`
- **临时转存文件**：`/tracks/power.tmp`
- **尺寸硬约束**：`POWER_LOG_MAX_BYTES = 100 * 1024` (102,400 字节，100KB)
- **FIFO 淘汰步长**：`POWER_LOG_TRIM_BYTES = 20 * 1024` (20,480 字节，20KB)

### 7.2 日志格式规范（采用 GPS 定位时区时间）
每条记录占一行，时间采用车辆 GPS 定位推算出的当地时区时间（包含时区偏置 `±HH:MM`）：
```text
[<YYYY-MM-DD HH:MM:SS ±HH:MM>] <EVENT_TYPE>: <DETAILS>
```
示例：
```text
[2026-10-30 22:15:20 +08:00] BOOT: System startup (Reset: 1, Batt: 8.15V, 95%, Pwr: ExtUSB, TF: Mounted)
[2026-10-30 22:15:25 +08:00] TIME_SYNC_GNSS: GNSS 3D Fix calibrated -> 2026-10-30 14:15:25 UTC
[2026-10-30 22:25:10 +08:00] CHG_THERMAL_PAUSE: Temp 55.4C >= 55.0C, paused charging
[2026-10-30 22:28:40 +08:00] THERMAL_DIM_WARN: Temp 60.5C >= 60.0C, backlight capped to 100/255
[2026-10-30 22:32:00 +08:00] CHG_THERMAL_RESUME: Temp 44.8C <= 45.0C, resumed charging
[2026-10-30 22:35:25 +08:00] STANDBY_ENTER: Standstill 20min timeout (Pwr: ExternalUSB, Batt: 8.20V, 98%)
[2026-10-30 22:45:25 +08:00] SHUTDOWN_STANDBY: Battery-only standby 10min timeout or SoC <= 15%, powerOff
[2026-10-30 23:02:10 +08:00] STANDBY_WAKEUP: Sustained vehicle motion detected (Batt: 8.20V, 98%)
[2026-10-30 23:40:00 +08:00] SHUTDOWN_LOW_BATT: Critical low battery (5.95V < 6.00V), auto shutdown
```

### 7.3 FIFO 淘汰算法与断电安全
1. 追加写入新日志前，若当前文件大小 + 新行长度 $> 100\text{ KB}$，触发裁剪；
2. 读取原文件，Seek 至 `POWER_LOG_TRIM_BYTES` 偏移处，继续向后扫描直至第一个换行符 `\n`，保证淘汰行完整性；
3. 将剩余最新数据块（约 80KB）流式写入 `/tracks/power.tmp`，调用 `sync()` 刷盘并关闭；
4. 移除原文件，并将临时文件原子重命名为 `/tracks/power.log`；
5. 追加新日志行，调用 `file.sync()` 完成落盘。全流程由递归互斥锁 `_sdMutex` 严格保护。

---

## 8. 三类行程统计与轨迹分卷技术契约 (Trip Categories & Track Splitting Contract)

### 8.1 行程枚举契约 (`TripCategory`)
```cpp
enum TripCategory : uint8_t {
    TRIP_SINGLE = 0, // 单次行程：随车辆通电/唤醒开始，连续静止 20min 待机或长按 2s 清零
    TRIP_DAILY  = 1, // 单日行程：每日 00:00:00 至 23:59:59，跨段全天累加，次日自动清零
    TRIP_MANUAL = 2, // 小记行程：手动 START / STOP，跨天跨次长期累计，手动终结
    TRIP_CATEGORY_COUNT = 3
};
```

### 8.2 并行多流轨迹文件命名规则与 10MB 自动分卷逻辑 (Parallel Streams & 10MB Split)
三类轨迹记录方式互不干扰、并行流式落盘：

| 行程类别 (`TripCategory`) | WGS-84 文件名 | GCJ-02 文件名 | 分卷、容量与闭合规则 |
| :--- | :--- | :--- | :--- |
| **0. 单次行程 (`TRIP_SINGLE`)** | `W-YYYYMMDD-HHMMSS.gpx` | `C-YYYYMMDD-HHMMSS.gpx` | 保持现有方式。每次通电/唤醒起步新建，连续静止 20min 休眠或单次归零时闭合存盘 |
| **1. 单日行程 (`TRIP_DAILY`)** | `W-Day-YYYYMMDD.gpx` | `C-Day-YYYYMMDD.gpx` | 100% 自动在后台并行生成。当日多次行程以 `<trkseg>` 多段自动缝合拼接，当地 GPS 时区午夜 00:00 跨天自动换新卷 |
| **2. 小记行程 (`TRIP_MANUAL`)** | `W-sub001-001.gpx` | `C-sub001-001.gpx` | 专属开关（【+ 小记开始】/【⏹ 小记结束】）。格式 `W(C)-subXXX-YYY.gpx`，**单卷最大严格保持在 10MB**，超出自动切卷为 `-002`, `-003`...；点击结束彻底闭合 |

### 8.3 相应页面视图切换、动态显隐与长按归零安全契约 (View Switcher & Safe Reset)
- **动态显隐准则**：
  - 当无活动小记时（`!manualTripActive`）：在 Page 1 仪表盘、Page 2 海拔页、Page 3 车速页、Page 4 轨迹页中，仅提供 `[TRIP单次]` 和 `[DAY单日]` 两个切换按钮，**不提供也不显示 `[SUB小记]` 按钮**；
  - 在 Page 1 仪表盘提供专属 `[+ 小记开始]` 触控按键；
  - 当点击开启小记后，`manualTripActive` 转为 `true`，全系统所有对应页面动态呈现 `[SUB小记]` 切换按钮，Page 1 操作按键变为 `[⏹ 小记结束]`，并自动切入 `TRIP_MANUAL` 视图；
  - 当点击结束小记后，小记安全封口，视图回退至 `TRIP_SINGLE`，`[SUB小记]` 按钮在所有页面再次自动隐藏。
- **Page 1 长按 2 秒归零作用域约束**：
  - 仅当 `activeViewCategory == TRIP_SINGLE` 时允许长按 2 秒触发 `executeFullTripReset()`（严格只清零单次行程，不影响 `TRIP_DAILY` 与 `TRIP_MANUAL` 统计）；
  - 当 `activeViewCategory == TRIP_DAILY` 或 `TRIP_MANUAL` 时，长按右下角卡片不执行清零并弹出提示条告知“仅单次行程可长按归零”。

---

## 9. TF 卡历史行程流水日志技术规范 (Historical Trip Journal: `/tracks/trips.csv`)

### 9.1 文件路径与数据格式
- **目标路径**：`/tracks/trips.csv`（MicroSD 卡根目录 `/tracks` 下）；
- **文件编码**：标准 UTF-8，逗号分隔，首行为固定字段标头；
- **首行标头契约**：
  ```csv
  Start Time,End Time,Category,Distance(km),Drive Time,Idle Time,Avg Speed(km/h),Max Speed(km/h),Climb(m),Max Alt(m),Min Alt(m),Max Lat G,Max Long G,GPX File
  ```

### 9.2 字段说明与格式
| 字段序号 | 字段名 | 格式 | 含义说明 |
| :--- | :--- | :--- | :--- |
| 1 | `Start Time` | `YYYY-MM-DD HH:MM:SS` | 行程起步时间（依据车辆 GPS 定位推算的本地时区时间） |
| 2 | `End Time` | `YYYY-MM-DD HH:MM:SS` | 行程归档结算时间（本地时区时间） |
| 3 | `Category` | 字符串 | 行程类别标识（`SINGLE` / `DAILY` / `SUB-001` 等） |
| 4 | `Distance(km)` | `%.2f` | 本次行程累计行驶距离（千米） |
| 5 | `Drive Time` | `HH:MM:SS` | 纯车动有效驾驶时间 |
| 6 | `Idle Time` | `HH:MM:SS` | 怠速停驶时间（等红灯、拥堵） |
| 7 | `Avg Speed(km/h)` | `%.1f` | 纯行驶平均速度 |
| 8 | `Max Speed(km/h)` | `%.1f` | 最高车速极值 |
| 9 | `Climb(m)` | `%.0f` | 累计爬升高度（米） |
| 10 | `Max Alt(m)` | `%.1f` | 最高海拔极值（米） |
| 11 | `Min Alt(m)` | `%.1f` | 最低海拔极值（米） |
| 12 | `Max Lat G` | `%.2f` | 极限横向离心 G 值 |
| 13 | `Max Long G` | `%.2f` | 极限纵向制动/加速 G 值 |
| 14 | `GPX File` | 字符串 | 本行程关联的轨迹相对路径（如 `single/W-20261101-073000.gpx`、`daily/W-Day-20261101.gpx`、`sub/W-sub001-001.gpx`） |

### 9.3 结算写入触发时机与防抖规则
1. **触发时机**：
   - **单次行程**：车辆熄火或连续静止满 20 分钟切入低功耗休眠前自动追加写入；或驾驶员在仪表盘右下角长按 2 秒全链路归零瞬间追加写入；
   - **单日行程**：每日午夜 00:00:00 跨天清零前自动追加写入当日全天汇总；
   - **小记行程**：驾驶员点击【⏹ 小记结束】结算归档瞬间追加写入；
2. **防抖过滤规则**：
   - 若 `tripDistanceKm < 0.05` 且 `movingDurationSec < 10`（如原地挪车、误触启停），判定为空跑，自动忽略不追加，保持日志整洁有效。

---

## 10. 三目录独立存储与 Microsoft OneDrive 云同步技术规范 (Tri-Folder & OneDrive Sync)

### 10.1 MicroSD 卡三目录拓扑、双条件配额与跨目录维护算法
三类轨迹分别存入各自独立子文件夹，杜绝海量轨迹混合混乱（支持 32GB~128GB 机内 FAT32 格式化；无卡或行车拔卡时降级为仅禁录制/日志运行，重插自动挂载自愈）：
- **单次目录**：`/tracks/single/`（存放 `W-YYYYMMDD-HHMMSS.gpx` 与 `C-*.gpx`，每小时自动切卷）；
- **单日目录**：`/tracks/daily/`（存放 `W-Day-YYYYMMDD.gpx` 与 `C-Day-*.gpx`，多段追加合并）；
- **小记目录**：`/tracks/sub/`（存放 `W-subXXX-YYY.gpx` 与 `C-sub*-*.gpx`，10MB 严格自卷）；
- **根目录**：`/tracks/`（存放 `trips.csv`、`power.log`、`.synced_ledger`）；
- **跨目录自动化维护契约**：
  1. `healUnclosedGpxFiles()`：系统启动与异常掉电恢复时，并发遍历 `single/`、`daily/`、`sub/` 及根目录，自动闭合尾部缺失的 `</trkseg></trk></gpx>`；
  2. `refreshStorageStats()`：自动汇总全目录已用空间、整卡可用剩余空间与轨迹总对数，更新系统上下文 `StorageStatus`；
  3. `enforceStorageQuotaDualGuard()`：执行**双条件配额保护**——当 `/tracks/` 总占用 **超过 TF 卡总容量的 50%** 或 **整卡可用剩余空间低于 200MB** 时，按时间倒序全局比对成对物理删除最旧的 `W/C` 文件对，直至 `/tracks/` 回落至 **≤ 40%** 且整卡剩余空间恢复至 **≥ 500MB**。

### 10.2 Microsoft OAuth 2.0 设备流授权规范 (Device Code Flow, RFC 8628)
- **协议端点**：
  - 授权申请：`POST https://login.microsoftonline.com/common/oauth2/v2.0/devicecode`
    - Body: `client_id={CLIENT_ID}&scope=offline_access Files.ReadWrite User.Read`
    - 响应提取：`device_code`、`user_code`、`verification_uri`、`interval`、`expires_in`
  - 轮询获取 Token：`POST https://login.microsoftonline.com/common/oauth2/v2.0/token`
    - Body: `grant_type=urn:ietf:params:oauth:grant-type:device_code&client_id={CLIENT_ID}&device_code={DEVICE_CODE}`
    - 响应 400（`authorization_pending`）保持静默轮询；
    - 响应 200 成功解析 `access_token` 与 `refresh_token` 并存入 NVS 命名空间 `"m5track"`。
- **令牌自动无感刷新机制**：
  - Body: `grant_type=refresh_token&client_id={CLIENT_ID}&refresh_token={SAVED_REFRESH_TOKEN}&scope=offline_access Files.ReadWrite`
  - 维持长时间断电或跨月离线后的自动重新连接。

### 10.3 Microsoft Graph API 全量同步、HTTPS 安全与增量记账规范
- **云端存储目录映射（固定全量同步范围）**：
  - 云端根路径：`OneDrive:/VehicleTracks/`
  - 同构同步文件：`trips.csv`、`power.log`，以及 `single/`、`daily/`、`sub/` 下**全部已闭合的 `W-*.gpx` 与 `C-*.gpx`（双坐标系全传）**；
- **增量防重记账机制 (`/tracks/.synced_ledger`) & 弱网退避**：
  - 只有已完整闭合的文件才允许同步；严格拦截并跳过记录器正在写入的活跃文件（`currentWgsFile` 等）；
  - 每次上传成功后，将相对路径（如 `single/W-20261101-080000.gpx`）与文件大小追加到 `.synced_ledger`；`trips.csv` 与 `power.log` 大小变化时自动增量覆盖上传；
  - 所有 HTTPS 请求强制启用 ESP-IDF CA 根证书包校验（禁用 `setInsecure()`）；弱网或 5xx/超时失败后按 **30s → 60s → 120s → 300s** 指数退避重试；
- **分卷上传策略**：
  - 小型文件（`< 4 MiB`，如 `trips.csv`、`power.log`、常规单次轨迹）：携 `Authorization: Bearer` 请求头直接通过 `PUT https://graph.microsoft.com/v1.0/me/drive/root:/VehicleTracks/{path}:/content` 直传；
  - 大型分卷（`>= 4 MiB`，如 10MB 小记轨迹）：先携 `Authorization: Bearer` 调用 `POST .../createUploadSession` 创建会话；随后向预签名 `uploadUrl` 执行 `PUT` 分块上传时**严禁携带 `Authorization` 请求头**（否则返回 `HTTP 401 Unauthorized`），且除末片外每个分片大小必须严格为 **320 KiB（327,680 字节）整数倍**（含 `Content-Range`）。

### 10.4 休眠前预同步执行时序 (Pre-Standby Cloud Sync Lifecycle)
```text
[连续静止 20min 判定]
         │
         ▼
[Step 1: 结算与存盘]
   ├─ TrackLogger::recordTripSummary(TRIP_SINGLE) -> 追加 /tracks/trips.csv
   ├─ TrackLogger::closeActiveStreams() -> 闭合当次 W/C-*.gpx 轨迹流
   └─ 保存 /littlefs/trip_state.json 快照 + 写 power.log (STANDBY_ENTER)
         │
         ▼
[Step 2: 网络与云端状态预判]
   WiFi.status() == WL_CONNECTED && OneDriveSyncService.isBound() ?
         ├─ [否 / 无网络 / 未绑定] ────> 直接跳转 Step 4 (立即入眠)
         └─ [是 / 网络畅通且已授权]
                   │
                   ▼
[Step 3: 前置预同步与屏幕提示]
   ├─ 屏幕绘制状态弹窗: "Cloud Sync: Uploading to OneDrive..."
   ├─ OneDriveSyncService::syncBeforeSleep(timeoutMs = 25000)
   │     ├─ refreshAccessToken() (若 access_token 即将过期)
   │     ├─ syncTripsCsv() & syncPowerLog() -> 上传汇总与黑匣子日志
   │     └─ 遍历上传未同步的刚闭合轨迹 (single/daily/sub 下 W-*.gpx 与 C-*.gpx)
   └─ 同步结束 / 25s 超时安全跳出
         │
         ▼
[Step 4: 分供电模式休眠与纯电池深度保护]
   ├─ M5.Display.setBrightness(0); M5.Display.sleep()
   ├─ [若存在外接供电 (USB-C / 6~24V HVIN)]
   │     └─ setCpuFrequencyMhz(80) 进入待机监视态 (IMU起步 / 触控唤醒并新启单次行程)
   └─ [若纯 NP-F550 电池供电]
         ├─ 若当前 SoC <= 15% -> 写 SHUTDOWN_STANDBY 并立即执行 M5.Power.powerOff()
         └─ 否则切断 EXT5V_EN (M135) 与 ESP32-C6 下电进入休眠；休眠满 10 分钟仍未唤醒则执行 M5.Power.powerOff()
```

### 10.5 M5Stack Tab5 (ESP32-P4) 硬件与底层驱动专项规范 (Hardware & SDIO Host Configuration)
- **ESP-Hosted SDIO Wi-Fi 6 引脚映射**：
  ESP32-P4 片上无 Wi-Fi 射频，Tab5 搭载板载 ESP32-C6 协处理器作为从机，通过 SDIO 4-bit 接口通讯。ESP-IDF 默认引脚（CLK=18, CMD=19, D0=14~D3=17）与 Tab5 物理走线不匹配，必须通过编译宏与 `hostedSetPins` 弱符号重定向到专用引脚：
  - `CONFIG_ESP_SDIO_PIN_CLK` = 12
  - `CONFIG_ESP_SDIO_PIN_CMD` = 13
  - `CONFIG_ESP_SDIO_PIN_D0`  = 11
  - `CONFIG_ESP_SDIO_PIN_D1`  = 10
  - `CONFIG_ESP_SDIO_PIN_D2`  = 9
  - `CONFIG_ESP_SDIO_PIN_D3`  = 8
  - 复位引脚 `pin_rst` = 15
- **Task Watchdog Timer (TWDT) 调度准则**：
  ESP-IDF 5.x / Arduino-esp32 3.x 已在核心层维护 TWDT，应用层避免强制覆盖 `idle_core_mask` 以防 Core 1 渲染突发耗时触发意外看门狗重启。
- **USB-Serial/JTAG 烧录与启动规范**：
  - 编译选项必须启用 `-DARDUINO_USB_CDC_ON_BOOT=1 -DARDUINO_USB_MODE=1`，以保证打印日志直接定向到原生 USB-Serial/JTAG 虚拟串口；
  - 烧录后若因驱动锁存保持在 Download 模式，向寄存器 `0x50110008` (RTC_CNTL_OPTION1_REG) 写入 `0` 清除 `RTC_CNTL_FORCE_DOWNLOAD_BOOT` 标志以正常引导 SPI Flash。

### 10.6 硬件时间、GNSS 星历注入与高程融合规范 (Time, GNSS & Elevation Architecture)
- **RX8130CE RTC 星期寄存器 (0x13) 校验陷阱**：
  M5Unified 库中 `RX8130_Class.inl` 对读出的星期数据有严格的一热码 (1-hot) 校验：`if (wd == 0 || (wd & (wd - 1)) != 0) return false;`。若寄存器 0x13 写入 0 或全 0 默认值，`M5.Rtc.getDateTime` 将永久拒绝返回时间。底层直写驱动必须按照 `(1u << (wday % 7))` 格式写入 0x13，并在开机探测地址 0x32 时探测 0x10 (秒寄存器) 而非空寄存器 0x00。
- **UBX-MGA-INI-TIME_UTC 辅助星历时间注入协议规范**：
  - u-blox NEO-M9N 协议中，`UBX-MGA-INI-TIME_UTC` 负载的 `tAccS` (秒精度) 位于偏移 16..17 (uint16_t)，`tAccNs` (纳秒精度) 位于偏移 20..23 (uint32_t)；
  - 严禁向偏移 16 写入 32 位纳秒数值，否则高 16 位会溢出污染 `tAccS` 达数万秒（导致高达十余小时的时间不确定度，严重拖慢 TTFF 冷启动）；
  - 开机自动从系统 RTC/NVS 获取 UTC 时间注入，同时严禁将大于 2 小时的陈旧地理坐标以高置信度（如 500m）注入，防止多普勒频移窗口被带偏至错误搜索区间。
- **海平面基准气压 ($P_0$) 动态校准、持久化与高程互补滤波**：
  - 传统固定 $1013.25\text{ hPa}$ 假定会导致海拔偏差达数十至数百米；
  - 首次捕获有效 GNSS 3D 定位（且 $DOP < 8.0$）瞬间，通过气压计实测值与 GPS 大地高瞬时反演当前微气候的海平面气压：
    $$P_0 = P \times \left(1 - \frac{h_{\text{GPS}}}{44330}\right)^{-5.25486}$$
  - 并持久化至 NVS (`m5track:sea_p0`)。开机或室内搜星期间，自动从 NVS 恢复校准海平面气压（或由最近一次 GPS 历史大地高结合当前气压反算初始 $P_0$），彻底消除开机显示 9m 假高度的缺陷；
  - 运行期间采用互补滤波融合高频气压微气压差分与低频 GPS 绝对高度针脚（75% 气压差分积分 + 25% GPS 绝对高度锚定），既平滑抑制了 GPS 的多径垂直跳变，又消除了气压计的天气气压漂移。
- **纯 UBX 模式下基于 `UBX-NAV-SAT` 的全星座可视星提取**：
  - `UBX-NAV-PVT` 中 `numSV` 仅代表**参与导航解算定位的卫星数**（在搜星未锁定期间恒等于 0）；
  - 在关闭 NMEA 输出的纯 UBX 模式下，开启 1Hz **`UBX-NAV-SAT` (`0x01, 0x35`)** 解析全部可视卫星（`satsInView`、四星座分布、仰角/方位角与载噪比 C/N0），确保搜星阶段界面也能实时展示天空中可视卫星数，避免用户误判为硬件脱机或死锁。


