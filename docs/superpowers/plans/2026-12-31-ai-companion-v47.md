# Reader AI 伴读系统重构执行计划（v4.7.0）

## 全局约束
- 工作树：`D:\su\Reader\worktrees\ai-companion-v47`（分支 `feat/ai-companion-v47`）。子代理都在此同一工作树工作，只能修改各自被分配的文件，禁止修改公共接线文件（`lib.rs`、`commands.rs`、`ai/mod.rs`、`models.rs`、`storage.rs`、`types/reader.ts`、`services/api.ts`、`MobileReaderView.tsx`、`MobileTtsRolesView.tsx`、`MobileTtsRolesView` 音色组件），公共类型和 API 方法已由控制器预置。
- Shell 统一 PowerShell 7，使用 `-LiteralPath`。
- 禁止 `window.confirm` / `alert` / `prompt`，弹窗确认使用内联确认条或状态卡片。
- 测试运行前在 PowerShell 中执行 `$env:Path = (Get-Content -LiteralPath "$env:TEMP\reader-mingw-bin-dir.txt" -Raw).Trim() + ';' + $env:Path` 以找到 MinGW gcc/as/dlltool/ar。
- 防剧透：所有面向读者的查询、人物、事件、关系、伏笔、RAG 和 Agent 工具严格限制 `chapter_index <= max_chapter_index`，按时间线回放状态，不回显未来章节信息。
- 人物分级：S（核心）/A（重要）/B（阶段）/C（群演临时）。C 直接归档，B 超过 50 章未出场自动归档，手动调整/锁定优先。
- 默认人物排序：当前章出场优先，再按截至当前章最近一次实际出场章节降序（不是被截断后的 last_chapter），同级按 S/A/B/C 与出场次数排序。
- 音色：合并进人物详情，与 TTS 页共用人物 ID 与音色档案，保留 TTS 快捷入口与全部现有试听/锁定/非旁白约束。
- 完整章节分析：默认优先读完整正文；按 `ai_max_context_chars` 动态分批，单章超长时按自然段切片多次分析并合并，保证每段正文都被读取。分析新章时携带最近 5 章摘要、相关人物/关系/事件、未回收伏笔及本地 BM25 检索原文。
- Agent：手写 Rust 循环（非框架），用户手动开启（`deepMode=true`）时最多 10 次模型轮次（前 8 轮工具查证，预留核验和最终回答轮次），支持取消、流式进度事件、引用与工具轨迹。自动入档仅限有真实原文证据匹配的事实，进入待核对冲突或应用时序变化，写入 `MemoryChange` 支持撤销。
- 完整重建：按书从第 1 章到当前章，预估时统计缺章与估算 Token/调用次数，在线书补抓缺章，后台可暂停/继续/取消，断点落盘，完成后原子切换，保留用户手动音色与手动调整，支持回滚。

## 任务分工（文件独占）
- Task 1 知识库内核 `src-tauri/src/ai/knowledge.rs`、`src-tauri/src/ai/knowledge_tests.rs`：V2 数据结构、旧档迁移、按章节回放防剧透、排序、分级/归档、合并去重、变更记录与撤销、证据校验。
- Task 2 章节记忆与 RAG 管线 `src-tauri/src/ai/memory.rs`、`src-tauri/src/ai/rag.rs`：完整正文动态分批、超长单章分段合并、历史上下文注入、前情提要重构与覆盖统计、BM25 索引缓存与按章范围检索。
- Task 3 Agent 运行时 `src-tauri/src/ai/agent.rs`、`src-tauri/src/ai/agent_tests.rs`：手写最多 10 轮循环、11 个只读工具、结构化动作解析、流式进度事件、取消、最终回答、证据核验与自动写入候选变更。
- Task 4 配音与人物统一 `src-tauri/src/tts/roles/analyze.rs`、`src-tauri/src/tts/roles/store.rs`、`src-tauri/src/tts/roles/mod.rs`、`src-tauri/src/tts/roles/templates.rs`、`src-tauri/src/tts/roles/types.rs`：修复本地说话人误判（`A 对 B 说` 应为 A）、跨批次场景记忆、失败不落盘成功缓存、候选人物带出场距离排序、与知识库人物 ID/音色双向同步、C 归档对齐。允许在 `tts/roles/tests.rs` 添加测试。
- Task 5 前端人物、事件、图谱组件 `src/mobile/reader/ai-companion/` 下 `CharacterBookView.tsx`、`CharacterDetailView.tsx`、`EventListView.tsx`、`EventDetailView.tsx`、`RelationshipGraphView.tsx`、`characterUtils.ts`：人物志一级视图、S/A/B/C/已归档筛选、最近出场排序、详情多 Tab（档案/脉络/事件/关系/音色）、全书与个人关系拓扑图（Canvas/SVG 轻量实现，无需新依赖）、事件列表与详情（含人物作用）。
- Task 6 前端伴读壳与问答/工具/重建 `src/mobile/reader/MobileAiSheet.tsx` 以及 `src/mobile/reader/ai-companion/` 下 `AskPanel.tsx`、`ToolsPanel.tsx`、`MemoryOverviewPanel.tsx`、`RebuildModal.tsx`：重构伴读中心四个一级 Tab（伴读问答、人物志、剧情记忆、AI 工具），整合子组件，支持深度分析开关、流式过程与工具轨迹、取消、引用跳转、AI 变更记录查看/撤销、前情提要覆盖提示、完整重建预估与进度控制。
- Task 7 共享音色编辑卡片 `src/mobile/reader/ai-companion/CharacterVoiceCard.tsx`：独立可复用音色编辑与试听组件，供人物详情内嵌，并可在听书角色详情复用；完全保留现有音色模板、基础音色、音调、语速、试听、锁定、恢复自动分配与旁白排除逻辑。
- Task 8 控制器（主线程）：`models.rs`、`storage.rs`、`commands.rs`、`ai/mod.rs`、`lib.rs`、`types/reader.ts`、`services/api.ts`、`useReaderStore.ts`、`MobileReaderView.tsx`、`MobileTtsRolesView.tsx`、预览 mock、版本号与 `misc/release-notes-v4.7.0.md`、整体接线与回归修复。

## 验证命令
- `bun test`
- `bunx tsc --noEmit`
- `cargo test --lib`（在 `src-tauri` 目录，先设置 MinGW PATH）
- `bun run build`
