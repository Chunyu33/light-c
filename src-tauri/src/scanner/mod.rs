// ============================================================================
// 扫描器模块 - 负责扫描Windows系统中的垃圾文件
// ============================================================================

pub(crate) mod big_file_exclusions;
pub(crate) mod big_files;
pub(crate) mod big_files_engine;
mod categories;
mod context_menu;
pub(crate) mod deep_junk;
mod file_info;
mod hotspot;
pub(crate) mod hotspot_engine;
pub(crate) mod leftover_whitelist;
mod leftovers;
pub(crate) mod recycle_bin;
mod registry;
mod registry_scoring;
mod scan_engine;
mod update_activity;
pub(crate) mod shell_icons;
mod ai_tool_cleaner;
mod social_scanner;

pub use categories::*;
pub use context_menu::*;
pub use file_info::*;
pub use hotspot::*;
pub use leftovers::*;
pub use registry::*;
pub use scan_engine::*;
pub use update_activity::*;
pub use shell_icons::*;
pub use ai_tool_cleaner::*;
pub use social_scanner::*;
