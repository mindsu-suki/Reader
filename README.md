# Reader v4 — IDE 沉浸式极客小说阅读器

基于 **Rust + Tauri v2 + React + TypeScript** 彻底重构的新一代 Windows 桌面电子书与在线书源阅读器（原 C++ Win32 v3.x 代码完整保留在 `archive/cpp-v3` 分支）。

## 核心特性

### 1. 像素级 IDE 深度伪装（完美融入编辑器）
- **8 套内置高还原度 IDE 预设主题**：
  - `VS Code Dark+ (Modern)` / `VS Code Light+ (Modern)` / `One Dark Pro`
  - `IntelliJ IDEA Dark (New UI)` / `IntelliJ IDEA Darcula (Classic)` / `IntelliJ IDEA Light`
  - `Tokyo Night (Fleet / Neovim)` / `Windows Terminal / Ghost`
- **自适应 IDE 窗口外壳**：切换 VS Code 主题自动呈现左侧 Activity Bar、标签栏（顶部亮条）与居中命令搜索框；切换 IntelliJ IDEA 主题自动切换为 IDEA New UI 顶栏（项目徽标 + `main` 分支 + Run/Debug 图标 + 底部亮条标签）。
- **5 种正文伪装渲染模式**：`/** JSDoc / Javadoc 注释块 */`、`// 单行代码注释`、`function() { 语法高亮包裹 }`、`[INFO] 实时服务日志流`、纯净 IDE 配色模式。
- **书名代码化 + 真实行号槽**：书架中的小说自动伪装为 `SessionManager.java`、`StreamTokenizer.rs` 等代码文件名，左侧显示可配置偏移量的连续行号。
- **摸鱼防御体系**：
  - `Alt + H`：系统级全局老板键，任意软件焦点下秒隐/秒显至系统托盘；
  - `Ctrl + Shift + X`：紧急伪代码屏（瞬间将正文替换为逼真的分布式限流器/分区租约源码）；
  - `F12`：无边框极简隐身浮层，支持 `Ctrl + 滚轮` 调透明度、`Ctrl + T` 置顶，直接叠放于真实 IDE 角落；
  - `Ctrl + Shift + P`：仿 IDE 命令面板，极速搜索并执行一切操作。

### 2. 笔趣阁 / 在线书源抓取 & 无广告净化引擎（纯 Rust）
- **多书源并发搜书**：内置多套笔趣阁与中文小说站模板，支持 GET/POST 与 UTF-8/GBK 编码自动识别。
- **URL 智能嗅探直连（免规则）**：站点换域名时无需改规则，直接粘贴任意小说目录页 URL，自动聚类提取章节目录并抽取正文。
- **CSS + XPath 双选择器引擎**：支持简洁 CSS 选择器（如 `.listmain a::attr(href)`），并直接兼容导入原版 `misc/bs.json` XPath 书源，内置一键批量测速与在线规则调试器。
- **强力广告净化 + 后台静默预加载**：自动剥离推广水印、求票提示、零宽干扰符并支持自定义正则过滤；自动缓存章节并在后台静默预取下一章。
- **全格式支持**：本地 `TXT`（自动防乱码 + 自定义章节正则）、`EPUB` 解析，以及局域网 **Legado (开源阅读)** 书架与阅读进度同步。

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Alt + H` | 全局老板键（隐藏 / 显示窗口至托盘） |
| `Ctrl + Shift + X` | 切换紧急伪代码屏 |
| `F12` | 无边框极简隐身浮层 |
| `Ctrl + Shift + P` | 打开仿 IDE 命令面板 |
| `Ctrl + 滚轮` | 调节窗口透明度 |
| `Ctrl + T` | 窗口置顶 / 取消置顶 |
| `Ctrl + O` | 导入本地 TXT / EPUB（也支持直接拖入窗口） |
| `←` / `→` | 上一章 / 下一章 |
| `Space` | 开始 / 暂停平滑自动滚屏 |
| `Ctrl + M` / `Ctrl + F` | 添加书签 / 全书检索 |
| `F5` / `Ctrl + F5` | 刷新在线目录 / 强制重抓当前章 |

## 构建与运行

- **云端编译**：推送代码至 `master` 分支，GitHub Actions（[.github/workflows/build.yml](.github/workflows/build.yml)）会自动运行 Rust 单测、前端打包并输出便携版 `Reader.exe` 与 NSIS 安装包。
- **本地开发**：需安装 Node/Bun 与 Rust (MSVC)，运行 `bun install && bun run tauri dev`。

## 免责声明
本软件为开源免费技术学习项目，软件本身不提供也不存储任何版权内容。所有在线规则与第三方网址均由用户自行配置与维护。
