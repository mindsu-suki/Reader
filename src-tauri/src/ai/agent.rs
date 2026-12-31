//! 手写最多 10 轮的小说深度分析 Agent（结构化 JSON 动作协议，兼容 OpenAI 兼容流式接口）。

use std::sync::Arc;

use tauri::AppHandle;
use tokio::sync::Mutex;

use crate::ai::client::StreamCancelHandle;
use crate::commands::AppState;
use crate::models::*;
use crate::storage::Storage;

pub const AGENT_MAX_ROUNDS: usize = 10;
pub const AGENT_TOOL_ROUNDS: usize = 8;

/// 执行一次深度分析 Agent，返回 (回答文本, 引用, 工具轨迹, 轮次数, 自动入档变更 ID, 冲突数, usage)。
/// runner 参数是为了支持单元测试注入模拟模型回复；生产传入 None 使用真实网关。
pub async fn run_deep_agent<F, Fut>(
    storage: Storage,
    settings: AppSettings,
    app: Option<AppHandle>,
    req: AiAskRequest,
    cancel_handle: Option<StreamCancelHandle>,
    on_progress: F,
) -> Result<AiAskResponse, String>
where
    F: FnMut(AgentProgressEvent) + Send,
{
    let _ = (storage, settings, app, req, cancel_handle, on_progress);
    Err("深度分析运行时正在初始化".to_string())
}

/// 可测试的运行器抽象：输入 messages 与剩余轮次，返回模型原始文本输出及最新 usage。
pub type AgentModelRunner = Arc<
    dyn Fn(Vec<AiChatTurn>, usize, u32, u32) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(String, AiUsageStats), String>> + Send>>
        + Send
        + Sync,
>;

/// 注入自定义 model_runner 的 Agent 核心循环，供集成测试验证 10 轮上限、工具执行、防剧透与证据核验。
pub async fn run_agent_with_runner<F>(
    storage: &Storage,
    max_chapter_index: usize,
    book_id: &str,
    question: &str,
    focus_label: Option<&str>,
    model_runner: AgentModelRunner,
    cancel_handle: Option<StreamCancelHandle>,
    mut on_progress: F,
) -> Result<AiAskResponse, String>
where
    F: FnMut(AgentProgressEvent) + Send,
{
    let _ = (storage, max_chapter_index, book_id, question, focus_label, model_runner, cancel_handle, on_progress);
    Err("未实现".to_string())
}

/// 纯函数工具执行入口：强制只读，所有返回内容严格限制在 `chapter_index <= max_chapter_index`。
pub fn execute_agent_tool(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    tool: &str,
    arguments: &serde_json::Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let _ = (storage, book_id, max_chapter_index, tool, arguments);
    Err(format!("未知工具: {tool}"))
}

pub fn agent_mutex() -> &'static Arc<Mutex<()>> {
    static CELL: once_cell::sync::Lazy<Arc<Mutex<()>>> = once_cell::sync::Lazy::new(|| Arc::new(Mutex::new(())));
    &CELL
}

#[allow(dead_code)]
fn _assert_state(_: &AppState) {}
