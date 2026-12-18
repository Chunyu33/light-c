// ============================================================================
// 命令模块 - 按功能域拆分
//
// 每个子模块对应一组相关的 Tauri 命令，避免单文件过大。
// 所有命令和公共类型通过 mod.rs 统一重新导出，
// lib.rs 只需 `use commands::*` 即可注册全部命令。
// ============================================================================

mod ai;
mod ai_file_tools;
mod ai_models;
mod app;
mod big_file_exclusions;
pub mod data;
mod delete;
mod disk;
mod disk_growth;
mod disk_health;
pub(crate) mod driver;
mod hotspot;
mod leftovers;
mod logger_cmd;
mod registry;
mod scan;
mod shell_icons;
mod ai_tools;
mod social;
mod system;
pub(crate) mod tools;
mod verify;

// 公共类型（供前端和其他模块使用）
pub use ai::*;
pub use ai_file_tools::*;
pub use ai_models::*;
pub use app::*;
pub use big_file_exclusions::*;
pub use data::*;
pub use delete::*;
pub use disk::*;
pub use disk_growth::*;
pub use disk_health::*;
pub use driver::*;
pub use hotspot::*;
pub use leftovers::*;
pub use logger_cmd::*;
pub use registry::*;
pub use scan::*;
pub use shell_icons::*;
pub use ai_tools::*;
pub use social::*;
pub use system::*;
pub use tools::*;
pub use verify::*;
