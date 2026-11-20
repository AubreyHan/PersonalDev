# 技术架构设计 (ARCHITECTURE) - M5Track-Tab5

---

## 1. 硬件连接与引脚定义 (Hardware Interconnect)

系统主控平台为 **M5Stack Tab5**（主控芯片为高性能双核 RISC-V 360/400MHz 的 **ESP32-P4NRW32**，默认运行 360MHz + LP 核 40MHz，搭配 16MB Flash 与 **32MB 超大 PSRAM**；无线协处理器为 **ESP32-C6**），外部扩展模组选用 **M5Stack Module GNSS (M135 / u-blox NEO-M9N)**。

### 1.1 硬件通信拓扑与引脚映射

| 外部模块 / 内部外设 | 接口协议 | ESP32-P4 引脚映射 | 说明 |
| :--- | :--- | :--- | :--- |
| **u-blox NEO-M9N (M135)** | 高速 UART | 首选 **GPIO 7 (`PC_RX`)** $\leftarrow$ M9N TXD / **GPIO 6 (`PC_TX`)** $\rightarrow$ M9N RXD (M5-Bus Pin 15/16)<br>备选自动探测 **GPIO 48/47** (Pin 22/23) 与 **GPIO 38 (RX0)/GPIO 37 (TX0)** (Pin 13/14)；PPS 默认 **GPIO 51** | 经由 M5-Bus 串口互联，支持自动轮询探测 38400 / 115200bps；MCX/SMA 标准外置有源天线 |
| **BMI270 (Tab5 板载主 IMU)** | 硬件 I2C (`M5.In_I2C`) | **GPIO 31 (SDA), GPIO 32 (SCL)** | Tab5 主板板载集成，I2C 地址 `0x68`；作为系统 Master IMU，中断直连 P4 RTC 引脚用于熄火微动唤醒，平时与副 IMU 并行采样加权均值融合，并在故障时提供基准源 |
| **BMI270 (Module GNSS 板载副 IMU)** | 硬件 I2C (`M5.In_I2C`) | **GPIO 31 (SDA), GPIO 32 (SCL)** | Module GNSS 板载集成（经 M5-Bus Pin 17/18 直连），出厂 PCB 硬件将 SDO 上拉至高电平，默认 I2C 地址为 `0x69`；与主 IMU 组成双冗余互验降噪系统，主片故障时 20ms 内无缝热切换接管 |
| **BMM150 (3轴地磁罗盘)** | 硬件 I2C (`M5.In_I2C`) | **GPIO 31 (SDA), GPIO 32 (SCL)** | Module GNSS 板载集成（挂载于 BMI270 0x69 的二级 AUX 总线），I2C 地址 `0x10`；因机身贴附 MagSafe 磁吸环在软件中彻底旁路，航向改由 GPS 航向与双 BMI270 融合陀螺仪解算（提示：Tab5 主总线 `0x10` 为 ES8388 音频解码芯片，严禁向主总线 `0x10` 写入地磁寄存器） |
| **BMP280 (气压/高程计)** | 硬件 I2C (`M5.In_I2C`) | **GPIO 31 (SDA), GPIO 32 (SCL)** | Module GNSS 板载集成，I2C 地址 `0x76`；用于 10Hz 气压定高互补融合与道路坡度计算 |
| **RX8130CE (硬件 RTC)** | 硬件 I2C (`M5.In_I2C`) | **GPIO 31 (SDA), GPIO 32 (SCL)** | Tab5 主板板载集成，I2C 地址 `0x32`；由 $70000\mu\text{F}$ 超级电容维持掉电走时，实现冷启动秒级注入 |
| **INA226 (高精度库仑计)** | 硬件 I2C (`M5.In_I2C`) | **GPIO 31 (SDA), GPIO 32 (SCL)** | Tab5 主板板载集成，I2C 地址 **`0x41`**（严禁写 `0x40`，`0x40` 为 ES7210 麦克风 ADC）；经 **$5\text{m}\Omega$** 精密分流电阻监测电压、充放电电流与整机功耗 |
| **PI4IOE5V6408 ×2 + IP2326** | 电源与 IO 扩展管理 | **GPIO 31 (SDA), GPIO 32 (SCL)** (`0x43`/`0x44`) | 管理外设供电使能（`EXT5V_EN`）、背部快拆 **NP-F550** (7.4V 2000mAh / 14.8Wh，6.0V 截止，标准续航约 6h；裸机版不含电池、Kit 版标配) 锂电池及 USB-C / 6~24V HVIN 宽压车载供电 |
| **音频与反馈（ES8388 + ES7210 + NS4150B）** | I2S + 硬件 I2C (`M5.In_I2C`) | **GPIO 31 (SDA), GPIO 32 (SCL)** (`0x10` / `0x40`) | `0x10` 为 ES8388 音频解码芯片，`0x40` 为 ES7210 四通道麦克风 AEC ADC，内置 1W/8Ω 扬声器提供操作确认提示音；Tab5 主板无内置振动马达与环境光传感器 |
| **5.0" IPS 高清屏** | MIPI-DSI (双通道) | ESP32-P4 专用 MIPI-DSI 接口 | 1280×720 分辨率 (ILI9881C / ST7123 自动识别)，60Hz 刷新率，支持全贴合大画幅双缓冲渲染 |
| **电容触控控制器** | 硬件 I2C (`M5.In_I2C`) | **GPIO 31 (SDA), GPIO 32 (SCL)** (`0x5D`/`0x14`) | GT911 / TDDI 多点电容触控，支持大热区点选与全屏滑动手势识别 |
| **MicroSD (TF 卡槽)** | 专用硬件 SPI | **SCK=43, MISO=39, MOSI=44, CS=42**（`GPIO 40/41` 设 `INPUT_PULLUP`） | 采用 `SdFat` 专用 SPI 驱动避免与 ESP32-C6 SDIO 冲突，原生支持长文件名 (LFN) 与机内 FAT32 格式化，双流记录 GPX |
| **ESP32-C6-MINI-1U** | 高速 SDIO 总线 | **CLK=12, CMD=13, D0=11, D1=10, D2=9, D3=8, RST=15** | 无线协处理器，提供 Wi-Fi 6 (802.11ax) 与 BLE 5.0 网络通信 |

> [!TIP]
> **I2C 物理总线正交架构与双 BMI270 冗余互验规范**：
> 1. **双 IMU 天然正交与免调硬件**：M5Stack 官方在 Module GNSS (M135) 的 PCB 上已将 BMI270 的 SDO 引脚硬件拉高至 $V_{\text{DDIO}}$，出厂物理地址即为 `0x69`；与 Tab5 板载的 `0x68` 天然正交，插上即用，无需用户飞线或拨码。
> 2. **双 IMU 冗余融合降噪与故障热切换 (Option A)**：
>    - **日常行车**：以 50Hz 并行轮询 `0x68` 与 `0x69`，进行加权均值滤波，白噪声与机械抖动降低约 30%（$\sqrt{2}$ 倍），显著提升 G 值靶图与隧道 DR 推算精度；
>    - **故障转移 (Failover)**：Master (`0x68`) 发生 I2C 超时或数据损坏时，20ms 内无缝切至 Slave (`0x69`)；
>    - **休眠唤醒**：停车满 20 分钟休眠时，仅由直连 P4 RTC 唤醒引脚的 Tab5 板载 `0x68` 监听车辆起步微动。
> 3. **MagSafe 磁干扰旁路**：BMM150 地磁计 (`0x10`) 因机身背部 MagSafe 强磁吸环饱和，固件完全旁路不读取，航向解算切换为 GPS 地面真航向与双 IMU 融合陀螺仪积分。
> 4. **全系统在线外设物理地址完全正交**：
>    - Tab5 板载：`BMI270(Master)` (`0x68`)、`RX8130CE` (`0x32`)、`INA226` (`0x41`)、`ES8388` (`0x10`)、`ES7210` (`0x40`)、`PI4IOE5V6408` (`0x43`/`0x44`)；
>    - Module GNSS 扩展：`BMI270(Slave)` (`0x69`)、`BMP280` (`0x76`)；
>    全系统所有在线传感器物理地址零冲突，总线访问稳定可靠。

---

## 2. 屏幕朝向与车规宽屏视口划分 (Viewport & Left Dock)

依据 M5GFX 官方硬件标准定义：
- M5Stack Tab5 在 `M5GFX` 库中采用标准横屏车载仪表盘模式：
  - `M5.Display.setRotation(1)`：**标准宽屏 (1280 × 720)**；
  - **物理布局**：机身侧面集成标准 **1/4"-20 摄影/车载螺孔**，直连车载吸盘球头支架；背部支持 NP-F550 电池卡扣快拆；SMA 外置天线接头由 Module GNSS 稳固引出；正面为整块全贴合高清防刮触控玻璃。
- **全屏坐标划分布局**：

```text
+------+-------------------------------------------------------------+ (1280 x 720)
|  🏠  |                                                             |
| 仪表 |                                                             |
|------|                                                             |
|14:35 |                                                             |
|28 秒 |                                                             |
|------|                                                             |
| 🛰️   |                                                             |
|18 3D |                   【 主内容安全绘制视口 】                  |
|------|                                                             |
| 📶   |                       1120 x 720 像素                       |
|热点  |                   (X: 160~1279, Y: 0~719)                   |
|------|                                                             |
| 🔋   |                   (BasePage 独占 720px 全高)                |
| 95%  |                                                             |
|------|                                                             |
| ☀️   |                                                             |
|24.5℃ |                                                             |
|------|                                                             |
|  ⚙️  |                       ● ○ ○ ○ ○ ○ ○ ○                       |
| 工具 |                 (切页浮现，3秒无操作自动隐藏)               |
+------+-------------------------------------------------------------+
(左侧160px 常驻Dock)                  (右侧1120px 全高主视口)
```

1. **左侧常驻触控 Dock (`X: 0~159, Y: 0~719`, 宽 160px, 全高 720px)**：
   - 彻底解放纵向像素，为驾驶员右手提供 6 大高频触控方块（每个方块约 $160 \times 105\text{px}$，触控面积极大，盲操容错率 100%）：
     - `🏠 仪表`：专职回首页；
     - `14:35`：专职跳 Page 7 世界时钟；
     - `🛰️ 18`：专职跳 GPS 详情；
     - `📶 热点`：专职跳网络配网；
     - `🔋 95%`：INA226 库仑计实时电量与充放电；
     - `☀️ 24.5℃`：专职跳 Page 6 天气预报；
     - `⚙️ 工具`：专职跳 Page 8 系统工具箱。
2. **右侧主内容安全视口 (`X: 160~1279, Y: 0~719`, 宽 1120px, 高 720px)**：
   - 比例为接近 16:10 的黄金视窗（1120×720），所有子页面均在此区域内进行全画幅独立绘制。

---

## 3. 系统整体架构拓扑图 (System Architecture)

```mermaid
flowchart TB
    subgraph Hardware Layer ["硬件外设层 (Hardware Layer)"]
        N9N["u-blox NEO-M9N<br>(M5-Bus UART 7/6; 备选 48/47, 38/37)"]
        BARO["BMP280 Baro<br>(I2C 0x76)"]
        MAG["BMM150 Compass<br>(AUX I2C 0x10, 旁路)"]
        IMU1["BMI270 Master<br>(Tab5 0x68)"]
        IMU2["BMI270 Slave<br>(M135 0x69)"]
        RTC["RX8130CE RTC<br>(I2C 0x32)"]
        INA["INA226 Fuel Gauge<br>(I2C 0x41, 5mΩ)"]
        LCD["5.0寸 IPS LCD<br>(MIPI-DSI 1280x720)"]
        SD["MicroSD Slot<br>(Hardware SPI)"]
        C6["ESP32-C6 Co-SoC<br>(Wi-Fi 6 / BLE 5)"]
    end

    subgraph Driver & HAL ["驱动与硬件抽象层 (M5Unified / HAL)"]
        drv_gnss["SparkFun u-blox GNSS Lib<br>(UBX-NAV-PVT / UBX-MGA)"]
        drv_i2c["I2C Bus Manager<br>(0x68/0x69/0x32/0x41/0x76/0x43/0x44)"]
        drv_rtc["RX8130CE RTC Driver"]
        drv_ina["INA226 Driver & Regs"]
        drv_gfx["M5GFX MIPI Engine<br>(32MB PSRAM Double Buffering)"]
        drv_tp["M5.Touch Gesture Manager"]
        drv_fs["SdFat File System Driver"]
    end

    subgraph Service Engines ["核心业务引擎层 (Core Services)"]
        engine_gnss["GNSS 数据解算器<br>(车载动态模式/静止死区锁/四星)"]
        engine_baro["气压-GNSS 高程互补滤波引擎<br>(BMP280 / 分米级平滑定高)"]
        engine_time["双源自适应时钟引擎<br>(GPS原子钟 ⇋ NTP ⇋ RX8130CE)"]
        engine_agps["u-blox AGPS (AssistNow) 极速注入服务"]
        engine_pwr["INA226 复合库仑计服务<br>(安时积分 + OCV 静态曲线校准)"]
        engine_weather["GPS 坐标反查实时气象引擎<br>(Open-Meteo REST / 12h双时段)"]
        engine_track["GPX 轨迹双流记录器<br>(WGS84+GCJ02/三目录/隐私暂停/快照)"]
        engine_dr["双 IMU 均值融合降噪与隧道 DR 推算引擎"]
        engine_net["Wi-Fi 6 & 安全门户<br>(WPA2随机码/STA管理/OTA/HTTPS CA)"]
        engine_cloud["Microsoft OneDrive 云同步引擎<br>(Device Code / 全量W-C同步 / 预同步)"]
    end

    subgraph Presentation ["UI 展示与触控路由 (Presentation Layer)"]
        dock["左侧 160px 常驻 Dock<br>(主页/时钟/GPS·REC·PAUSE/WiFi/电池/天气/工具)"]
        subgraph MainPages ["右侧 1120x720 全高视口 (公英制切换 / 防分心锁)"]
            p1["Page 1: 驾驶主仪表盘 (360px大罗盘/车速热区/仅单次长按2s清零)"]
            p2["Page 2: 海拔高度与1050px宽连续起伏折线图"]
            p3["Page 3: 车速变化与1050px宽连续折线图 (95/120纯视觉变色)"]
            p4["Page 4: 矢量自驾轨迹 (全画幅铺满+重启GPX恢复+悬浮HUD)"]
            p5["Page 5: 车辆动态 G 值靶图 (400px) 与姿态水平仪 (一键校准)"]
            p6["Page 6: 12小时大字双时段天气预报 (前后12h一键切)"]
            p7["Page 7: 多时区世界时钟 (2x2宽幅530x320大卡片)"]
            p8["Page 8: 2x2动态扩展工具箱 (5核心工具自动分2页)"]
        end
        dock -.->|点击🏠| p1
        dock -.->|点击时钟| p7
        dock -.->|点击天气| p6
        dock -.->|点击工具| p8
    end

    N9N --> drv_gnss --> engine_gnss
    BARO --> drv_i2c --> engine_baro
    MAG --> drv_i2c --> engine_dr
    IMU1 --> drv_i2c --> engine_dr
    IMU2 --> drv_i2c --> engine_dr
    RTC --> drv_rtc --> engine_time
    INA --> drv_ina --> engine_pwr
    SD --> drv_fs --> engine_track
    C6 --> engine_net
    engine_gnss --> MainPages
    engine_baro --> MainPages
    engine_time --> dock
    engine_pwr --> dock
    engine_weather --> MainPages
    engine_dr --> p4
```

---

## 4. FreeRTOS 多核多任务并发设计 (ESP32-P4NRW32 Dual RISC-V 360/400MHz)

ESP32-P4NRW32 拥有双核高性能 RISC-V 处理器（360/400MHz 随批次规格，默认运行 360MHz + LP 核 40MHz），具备超强算力与独立中断流水线。为确保 **10Hz/25Hz 高频 GPS 串口零丢包**、**1280×720 大画幅 60fps 丝滑双缓冲渲染** 与 **网络/写入不阻塞实时仪表**，任务划分如下：

| 任务名称 (Task) | 运行核心 (Core) | 优先级 | 职责与周期 |
| :--- | :--- | :--- | :--- |
| **`gnssTask`** | **Core 0** | 优先级 5 (高) | 负责从 UART 高频读取 NEO-M9N 的 UBX 帧（5Hz/10Hz），实时解析 `NAV-PVT` 与 `NAV-SIG`，填充线程安全全局数据池。 |
| **`netTask`** | **Core 0** | 优先级 2 (低) | 调度 ESP32-C6 协处理器执行 Wi-Fi 6 扫描、SoftAP 直连 Web 响应、NTP 时间同步与 AssistNow 星历下载。异步非阻塞。 |
| **`uiTask`** | **Core 1** | 优先级 4 (中高) | 负责 M5GFX 双缓冲绘制（在 32MB PSRAM 中以 60fps 刷新 1120×720 画布）、调度左侧 Dock 点击与全屏滑动手势。 |
| **`trackLoggerTask`** | **Core 1** | 优先级 3 (中) | 周期性（1Hz）读取最新位置，流式格式化 XML GPX 双文件追加至 TF 卡，定期触发 `file.sync()`。 |
| **`pwrTask`** | **Core 1** | 优先级 1 (低) | 500ms 周期读取 INA226 (`0x41`) 寄存器，运行安时积分与 OCV 电池校准，监听车充电压通断。 |

---

## 5. 核心模块与业务算法设计

### 5.1 双源高精时钟与地库极速热启动引擎 (Dual-Source Time & Warm-Start Engine)
1. **地库出库极速温启动 (Fast Warm-Start)**：
   - 熄火断电时，将最后一次有效 3D 坐标自动持久化至片上 Flash NVS；
   - 再次冷开机时，系统从 **RX8130CE 硬件 RTC（I2C `0x32`）** 读取当前真实时间，结合 NVS 历史坐标，通过 `UBX-MGA-INI-POS_LLH` 与 `UBX-MGA-INI-TIME_UTC` 注入 M9N 串口；
   - 驶出地库锁星耗时从 35s+ 骤降至 10~15s。
2. **权威时钟闭环**：
   - 定位成功后，NEO-M9N 卫星原子钟时间（纳秒级精度）接管系统主时钟，自动计算大地经度时区偏移（中国为 UTC+8），并反向校准 RX8130CE，保证长年离线精度。

### 5.2 左侧常驻 Dock 与 1120×720 画布双缓冲 (UI Engine)
- 利用 ESP32-P4 的 **32MB 超大 PSRAM**，分配完整的 1280×720 16-bit 显存双缓冲画布（每帧仅耗费约 1.8MB PSRAM，内存极度富余）；
- **左侧 160px 常驻 Dock**：单点直达各个专职页面，完全解耦“主页”与“时钟/天气”手势冲突；
- **右侧 1120×720 安全视口**：子页面在此画布中渲染，每一帧前调用 `canvas.fillRect(160, 0, 1120, 720, TFT_BLACK)`。

### 5.3 轨迹流式写入、50%容量配额与断电自愈 (Safe GPX Logging & SdFat)
- **底层文件系统引擎 (SdFat)**：选用 `SdFat` 库，开启长文件名 (LFN) 支持；
- **双文件并行命名**：`W-yyyymmdd-hhmmss.gpx`（原始 WGS-84）与 `C-yyyymmdd-hhmmss.gpx`（国测局 GCJ-02 火星坐标，多项式转换 $<15\mu\text{s}$）；
- **1 小时自动截断切片**：连续行驶每满 3600 秒（3600 点）自动闭合双文件并在下一秒新建分卷，保障长途自驾单文件体量适中且合并无缝；
- **TF 卡 50% 容量配额与自动循环覆盖**：
  - 严格限制 `/tracks/` 目录总占用不超过 TF 卡总容量的 **50%**（例如 32GB 卡配额为 16GB，可记录 3000+ 小时自驾）；
  - 达到 50% 阈值时自动成对删除最古老的 `W-` 与 `C-` 历史轨迹，释放至 40% 以下，确保存储永不写满并为用户保留 50% 空间；
- **4 级断电自愈**：每点预写尾标签 `</trkseg></trk></gpx>`、10 秒定时 `file.sync()`，开机毫秒级扫描修复。
- **MagSafe 强磁免疫航向算法**：为支持机身粘贴 MagSafe 磁吸环，系统在底层旁路屏蔽 BMM150 地磁计，航向角 100% 由 GPS 地面真航向与 BMI270 陀螺仪 Z 轴高频积分融合，停稳锁死零漂。

### 5.4 板载 INA226 复合软硬件库仑计体系 (Power Management & INA226)

```text
       +--------------------------------------------------------------+
       |               Tab5 主板板载电源与测量架构                    |
       |  +--------------------+         +-------------------------+  |
       |  | NP-F550 快拆电池组 | ------> | 5mΩ 精密分流电阻 (Rs)   |  |
       |  | (2000mAh, 7.4V)    |         +------------+------------+  |
       |  +--------------------+                      |               |
       |                                              v               |
       |                              +----------------------------+  |
       |                              | TI INA226 (I2C: 0x41)      |  |
       |                              | 16-bit ΔΣ ADC (Vbus, Ish)  |  |
       |                              +---------------+------------+  |
       +----------------------------------------------|---------------+
                                                      | I2C (Wire)
                                                      v
+---------------------------------------------------------------------+
| ESP32-P4 主控 (Core 1 - pwrTask) - PowerMonitorService              |
|                                                                     |
|  +---------------------------------------------------------------+  |
|  | 500ms 周期采样与物理量换算 (Physical Measurement)              |  |
|  | - Vbus = REG_02 * 1.25 mV (总线实时电压)                       |  |
|  | - I    = REG_04 * 0.1 mA  (充放电瞬态电流, CAL=10240)          |  |
|  | - P    = REG_03 * 2.5 mW  (即时功耗)                           |  |
|  +-------------------------------+-------------------------------+  |
|                                  |                                  |
|  +-------------------------------v-------------------------------+  |
|  | 动态软件安时积分器 (Coulomb Integrator)                        |  |
|  | - ΔQ = I * Δt * η (放电 η=1.0, 充电 η=0.95)                   |  |
|  | - Q_rem = clamp(Q_rem + ΔQ, 0, 2000 mAh)                      |  |
|  +-------------------------------+-------------------------------+  |
|                                  |                                  |
|  +-------------------------------v-------------------------------+  |
|  | 静态开路电压漂移自动校准 (OCV Calibrator)                      |  |
|  | - 条件: |I| < 20mA 持续 5 秒 (车辆静置/停车平稳态)             |  |
|  | - 动作: 查表 11 节点锂电 OCV 曲线计算 SoC_ocv                  |  |
|  | - 更新: Q_rem = 2000 * SoC_ocv / 100 (消除长时累积零漂)       |  |
|  +-------------------------------+-------------------------------+  |
|                                  |                                  |
|  +-------------------------------v-------------------------------+  |
|  | 状态派发与续航预测 (Event Broadcast)                          |  |
|  | - SoC% = round(Q_rem / 2000 * 100)                             |  |
|  | - 写入全局 SystemState，驱动左侧 Dock 电池图标与双色渲染      |  |
|  |   (有外接电源显绿色 ⚡ 95%，无外接电源显红色 🔋 95%)          |  |
|  +---------------------------------------------------------------+  |
+---------------------------------------------------------------------+
```

1. **芯片配置与校准推导**：
   - 寄存器配置字 `0x4127`（16次平均采样，1.1ms 转换周期）；
   - 分流电阻 $R_{\text{shunt}} = 5\text{ m}\Omega$，选取电流分辨率 $\text{Current\_LSB} = 0.1\text{ mA/bit}$，推导出校准寄存器：
     $$\text{CAL} = \text{trunc}\left(\frac{0.00512}{0.0001 \times 0.005}\right) = 10240\ (0\text{x}2800)$$
2. **复合算法优势**：
   - **动态抗压降**：行车大功率时电压波动不引起电量跳变，积分电量极度稳定；
   - **静态抗漂移**：静置（$|I| < 20\text{mA}$ 保持 5 秒）自动以 11 节点 OCV 标定表对冲归零，长效精准。

### 5.5 双 BMI270 冗余互验与均值降噪架构 (Dual-IMU Redundancy & Fusion)

```text
  +--------------------------+          +--------------------------+
  | Tab5 主板 BMI270 (0x68)  |          | Module GNSS BMI270(0x69) |
  | (Master IMU, 直连RTC中断)|          | (Slave IMU, SDO上拉出厂)  |
  +------------+-------------+          +------------+-------------+
               | 50Hz I2C 采样                       | 50Hz I2C 采样
               +------------------+  +---------------+
                                  |  |
                                  v  v
        +-------------------------------------------------------+
        | ImuDriver / DeadReckoningService (双芯片状态机)        |
        |                                                       |
        | 1. 健康心跳检测与交叉互验 (Cross-Checking)            |
        |    - 校验两芯片角速度偏差: |ω_z1 - ω_z2| < 0.05 rad/s   |
        |    - 若单芯片超时/校验失败: 触发 Failover 报警切单片   |
        |                                                       |
        | 2. 均值降噪数据融合 (Dual-IMU Noise Reduction)         |
        |    - a_fused = 0.5 * (a_master + a_slave)             |
        |    - ω_fused = 0.5 * (ω_master + ω_slave)             |
        |    - 白噪声降低 √2 (约 30%)，大幅提升 G 值与姿态平滑度 |
        |                                                       |
        | 3. 故障容灾热切换 (Failover Hot-Standby)              |
        |    - 0x68 异常时 20ms 内无缝将 0x69 提为主数据源      |
        |                                                       |
        | 4. 熄火深度休眠监听 (Deep Sleep Wakeup)               |
        |    - 停车满 20 分钟休眠时，仅由 0x68 硬件中断监听微动 |
        +-------------------------------------------------------+
```

---

## 6. 代码工程目录结构设计 (PlatformIO 推荐结构)

```text
m5-vehicle-tracker/
├── platformio.ini              # PlatformIO 项目依赖与编译配置 (board = m5stack-tab5)
├── src/
│   ├── main.cpp                # 系统入口、FreeRTOS 任务初始化与分发
│   ├── config.h                # 引脚配置、常量参数、波特率
│   ├── model/
│   │   └── SystemState.h       # 全局系统状态结构体（线程安全数据交换池）
│   ├── driver/
│   │   ├── GnssDriver.h/.cpp   # NEO-M9N 串口与车载模式/死区调优
│   │   ├── BaroDriver.h/.cpp   # Module GNSS 板载 BMP280 气压/温度 I2C 驱动
│   │   ├── CompassDriver.h/.cpp# Module GNSS 板载 BMM150 地磁电子罗盘驱动 (MagSafe 旁路)
│   │   ├── ImuDriver.h/.cpp    # 双 BMI270 (0x68/0x69) 冗余采样、均值融合与容灾驱动
│   │   ├── RtcDriver.h/.cpp    # Tab5 板载 RX8130CE 硬件 RTC 读写
│   │   ├── Ina226Driver.h/.cpp # Tab5 板载 INA226 (0x41, 5mΩ) 寄存器底层驱动
│   │   └── HapticDriver.h/.cpp # 音频反馈控制 (ES8388 + NS4150B 扬声器提示音；Tab5 无内置振动马达)
│   ├── service/
│   │   ├── AltitudeFusion.h/.cpp # 气压计与 GNSS 高程互补滤波算法
│   │   ├── DeadReckoningService.h/.cpp # 盲区 6 轴 IMU 陀螺仪偏航角与速度推算
│   │   ├── TunnelService.h/.cpp  # 全国特长隧道自动吸附与单维轴线约束引擎
│   │   ├── TunnelDb.h            # 全国特长隧道微型数据库 (LittleFS / PSRAM)
│   │   ├── PowerMonitorService.h/.cpp # INA226 复合库仑计服务 (安时积分 + OCV)
│   │   ├── TimeService.h/.cpp  # 双源时钟调度（NTP / GPS / RTC 闭环）
│   │   ├── AgpsService.h/.cpp  # u-blox AssistNow 网络拉取与注入
│   │   ├── WeatherService.h/.cpp # GPS 坐标反查实时天气 (12h 双时段)
│   │   ├── TrackLogger.h/.cpp  # GPX 轨迹双流并行落盘与自动切片
│   │   └── NetworkManager.h/.cpp # ESP32-C6 Multi-SSID 管理、Web 配网与文件下载
│   └── ui/
│       ├── UiManager.h/.cpp    # 屏幕旋转设置、全宽 1120x720 视口管理
│       ├── components/
│       │   ├── LeftDock.h/.cpp       # 左侧 160px 常驻 Dock (主页/时钟/GPS/WiFi/电池/天气/工具)
│       │   └── PageIndicator.h/.cpp  # 底部悬浮页码指示器 (8圆点，3秒自动隐藏)
│       └── pages/
│           ├── BasePage.h            # 页面基类（封装 1120x720 安全视口裁剪）
│           ├── PageInit.h/.cpp       # 开机自检与初始化搜星页
│           ├── PageWifiConfig.h/.cpp # Wi-Fi 配网二维码与引导页
│           ├── Page1Dashboard.h/.cpp # 核心驾驶仪表盘 (360px大罗盘/车速热区/长按2s清零)
│           ├── Page2Altitude.h/.cpp  # 海拔高度1050px宽连续折线图与极值详情
│           ├── Page3Speed.h/.cpp     # 车速变化1050px宽连续折线图与最高时速 (MAX/AVG)
│           ├── Page4Trail.h/.cpp     # 矢量自驾轨迹地图 (全画幅自适应铺满+悬浮HUD)
│           ├── Page5Dynamics.h/.cpp  # 车辆动态G值圆 (400px靶图) 与姿态坡度水平仪
│           ├── Page6Weather.h/.cpp   # 12小时大字双时段气象预报 (前后12h一键切换)
│           ├── Page7WorldClock.h/.cpp # 多时区世界时钟 2x2 宽幅 530x320 大卡片
│           ├── SubPageEditClock.h/.cpp # 世界时钟卡片修改子页 (GPS经度定位 / 区域大热区)
│           ├── PageToolsGrid.h/.cpp  # 2x2 宽幅工具箱主页 (支持>4自动扩页)
│           └── tools/
│               ├── ToolTfManager.h/.cpp  # 工具1: TF卡存储管理 (格式化/轨迹列表/WiFi直传)
│               ├── ToolWifi.h/.cpp       # 工具2: Wi-Fi网络管理 (已存列表/删除/增加网络)
│               ├── ToolGnss.h/.cpp       # 工具3: GPS卫星详情 (四星分布/载噪比C/N0柱状图)
│               └── ToolSettings.h/.cpp   # 工具4: 屏幕背光与系统偏好/库仑计实时功耗
```
