# 开发需求与设计文档库 (DevDoc)

本仓库专门用于沉淀与管理各个独立开发项目的**产品需求 (PRD)、技术架构方案 (Architecture)、详细规格 (Spec)** 以及**面向 Antigravity AI 的 Vibe Coding 实施路线图 (Implementation Plan)**。

---

## 目录组织规范

每个开发项目在根目录下独占一个子目录：

```text
DevDoc/
├── .agents/
│   └── skills/
│       └── vibe-spec-architect/    # 交互式需求梳理与 Vibe Coding 文档管理 Skill
├── <project-1-slug>/               # 项目 1 文档目录
│   ├── README.md                   # 项目概览与索引
│   ├── PRD.md                      # 产品需求与验收标准
│   ├── ARCHITECTURE.md             # 技术架构设计与选型
│   ├── SPEC.md                     # 详细接口/数据模型定义
│   └── IMPLEMENTATION_PLAN.md      # Vibe Coding 原子任务拆解
└── <project-2-slug>/               # 项目 2 文档目录
    └── ...
```

---

## 已收录项目 (Projects)

- [file-purger](file:///Users/aubreyhan/Tools/git_repo/PersonalDev/OldFileDelete/Docs/README.md)（已移至 `OldFileDelete/Docs/`）：专为 macOS 深度打造的轻量级纯菜单栏旧文件自动清理工具，支持父子目录防重叠、系统废纸篓 FIFO 容量控顶、置顶免死白名单、瀑布式优先规则（列出/保留/直接删除/逐一询问确认）与 FSEvents 内核级零压力监听。
- [m5-vehicle-tracker](file:///Users/aubreyhan/Tools/git_repo/PersonalDev/EPS32-CarTrack/Docs/README.md)（已移至 `EPS32-CarTrack/Docs/`）：基于 M5Stack Core2 + u-blox NEO-M9N 的车载高精度轨迹记录仪与多功能数字仪表系统。
- [github-auto-sync](file:///Users/aubreyhan/Tools/git_repo/PersonalDev/GithubSync/Docs/README.md)（已移至 `GithubSync/Docs/`）：基于 Tauri 2.0 (Rust) + React 的轻量级桌面系统托盘应用，支持多目录 Git 仓库自动递归发现、动态监听与 4 种模式策略化自动同步。
- [qnap-photosphere](file:///Users/aubreyhan/Tools/git_repo/PersonalDev/DevDoc/qnap-photosphere/README.md)：基于 Go + QPKG 原生打包的威联通 NAS 全能相册与资产清洗中枢，集成 Immich 协议兼容与 CPU 友好型 AI 整理。
- [garmin-activity-exporter](file:///Users/aubreyhan/Tools/git_repo/PersonalDev/GarminActivity/Docs/README.md)（已移至 `GarminActivity/Docs/`）：基于 macOS 原生 Swift + SwiftUI 构建的轻量桌面应用，对接 Garmin Connect Personal API，支持 Token 接口自动探测双区、单日历起始日期选择、动态现有运动类型多选筛选、5 项基础信息列表展示，以及勾选单个/多个活动下载与同类型活动合并导出（GPX/TCX/FIT）。
- [english-word](file:///Users/aubreyhan/Tools/git_repo/PersonalDev/EnglishWord/Docs/README.md)（已移至 `EnglishWord/Docs/`）：基于 React 19 + Vite PWA (IndexedDB 离线优先) 与 Cloudflare 全家桶 (Pages + Workers + D1 + Workers AI) 的跨平台多租户英语单词学习与艾宾浩斯复习系统，支持听说读写四步递进式闯关与盲测复习回炉机制。
- [photo-album](file:///Users/aubreyhan/Tools/git_repo/PersonalDev/Photo%20Album/Docs/PRD.md)（已移至 `Photo Album/Docs/`）：专为威联通 QNAP TS-873A (QTS 5.x) 打造的原生 QPKG 照片定时导入、Live Photo 配对、MD5 判重与按拍摄日期归档软件。
- [photo-cleaner](file:///Users/aubreyhan/Tools/git_repo/PersonalDev/PhotoCleaner/Docs/README.md)（已移至 `PhotoCleaner/Docs/`）：基于原生 Swift 6 + SwiftUI + PhotoKit + Vision 的 macOS 系统相册“那年今日（366 天切片）”渐进式清理与相簿归属管理工具，支持年份分组网格、空格大图快审、当日相似图同屏对比、相簿归属双向调整与空相簿/空文件夹即刻自动删除。

---

## 如何使用内置 Skill 协作

本项目已配置 Workspace Skill：`vibe-spec-architect`。

在与 Antigravity 对话时：
1. **提出新项目需求**：例如直接说明：*“我想做一个新的 CLI 工具，用来自动同步 Markdown 笔记到 Notion，帮我梳理需求并建立项目文档。”*
2. **交互式迭代**：通过多轮对话补充边界、技术选型或修改功能。
3. **自动建档**：系统会在对应的 `./<project-slug>/` 下生成或更新结构化文档。
4. **Vibe Coding 直达**：在后续实际编码阶段，直接引用对应的 `IMPLEMENTATION_PLAN.md` 即可引导 AI 分阶段精准编码。
