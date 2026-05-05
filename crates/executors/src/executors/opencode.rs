use std::{cmp::Ordering, path::Path, sync::Arc, time::Duration};

use async_trait::async_trait;
use command_group::AsyncGroupChild;
use convert_case::{Case, Casing};
use derivative::Derivative;
use futures::StreamExt;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::{io::AsyncBufReadExt, process::Command};
use ts_rs::TS;
use workspace_utils::{command_ext::GroupSpawnNoWindowExt, msg_store::MsgStore};

use crate::{
    approvals::ExecutorApprovalService,
    command::{CmdOverrides, CommandBuildError, CommandBuilder, apply_overrides},
    env::{ExecutionEnv, RepoContext},
    executors::{
        AppendPrompt, AvailabilityInfo, BaseCodingAgent, ExecutorError, ExecutorExitResult,
        SlashCommandDescription, SpawnedChild, StandardCodingAgentExecutor,
        opencode::types::OpencodeExecutorEvent, utils::reorder_slash_commands,
    },
    logs::utils::patch,
    model_selector::{AgentInfo, ModelInfo, ModelProvider, PermissionPolicy, ReasoningOption},
    profile::ExecutorConfig,
    stdout_dup::create_stdout_pipe_writer,
};

mod models;
mod normalize_logs;
pub(crate) mod sdk;
mod slash_commands;
pub(crate) mod types;

use sdk::{
    AgentInfo as SDKAgentInfo, LogWriter, RunConfig, build_authenticated_client,
    generate_server_password, list_agents, list_commands, list_providers, run_session,
    run_slash_command,
};
use slash_commands::{OpencodeSlashCommand, hardcoded_slash_commands};
use types::{Config, ProviderModelInfo};

#[derive(Derivative, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[derivative(Debug, PartialEq)]
pub struct Opencode {
    #[serde(default)]
    pub append_prompt: AppendPrompt,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", alias = "mode")]
    pub agent: Option<String>,
    /// Auto-approve agent actions
    #[serde(default = "default_to_true")]
    pub auto_approve: bool,
    /// Enable auto-compaction when the context length approaches the model's context window limit
    #[serde(default = "default_to_true")]
    pub auto_compact: bool,
    #[serde(flatten)]
    pub cmd: CmdOverrides,
    #[serde(skip)]
    #[ts(skip)]
    #[derivative(Debug = "ignore", PartialEq = "ignore")]
    pub approvals: Option<Arc<dyn ExecutorApprovalService>>,
}

/// Represents a spawned OpenCode server with its base URL
struct OpencodeServer {
    #[allow(unused)]
    child: Option<AsyncGroupChild>,
    base_url: String,
    server_password: ServerPassword,
}

impl Drop for OpencodeServer {
    fn drop(&mut self) {
        // kill the process properly using the kill helper as the native kill_on_drop doesn't work reliably causing orphaned processes and memory leaks
        if let Some(mut child) = self.child.take() {
            tokio::spawn(async move {
                let _ = workspace_utils::process::kill_process_group(&mut child).await;
            });
        }
    }
}

type ServerPassword = String;

impl Opencode {
    fn build_command_builder(&self) -> Result<CommandBuilder, CommandBuildError> {
        let builder = CommandBuilder::new("npx -y opencode-ai@1.2.27")
            // Pass hostname/port as separate args so OpenCode treats them as explicitly set
            // (it checks `process.argv.includes(\"--port\")` / `\"--hostname\"`).
            .extend_params(["serve", "--hostname", "127.0.0.1", "--port", "0"]);
        apply_overrides(builder, &self.cmd)
    }

    /// Compute a cache key for model context windows based on configuration that can affect the list of available models.
    fn compute_models_cache_key(&self) -> String {
        serde_json::to_string(&self.cmd).unwrap_or_default()
    }

    /// Common boilerplate for spawning an OpenCode server process.
    async fn spawn_server_process(
        &self,
        current_dir: &Path,
        env: &ExecutionEnv,
    ) -> Result<(AsyncGroupChild, ServerPassword), ExecutorError> {
        let command_parts = self.build_command_builder()?.build_initial()?;
        let (program_path, args) = command_parts.into_resolved().await?;

        let server_password = generate_server_password();

        let mut command = Command::new(program_path);
        command
            .kill_on_drop(true)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .current_dir(current_dir)
            .env("NPM_CONFIG_LOGLEVEL", "error")
            .env("NODE_NO_WARNINGS", "1")
            .env("NO_COLOR", "1")
            .env("OPENCODE_SERVER_USERNAME", "opencode")
            .env("OPENCODE_SERVER_PASSWORD", &server_password)
            .args(&args);

        env.clone()
            .with_profile(&self.cmd)
            .apply_to_command(&mut command);

        let child = command.group_spawn_no_window()?;

        Ok((child, server_password))
    }

    /// Handles process spawning, waiting for the server URL
    async fn spawn_server(
        &self,
        current_dir: &Path,
        env: &ExecutionEnv,
    ) -> Result<OpencodeServer, ExecutorError> {
        let (mut child, server_password) = self.spawn_server_process(current_dir, env).await?;
        let server_stdout = child.inner().stdout.take().ok_or_else(|| {
            ExecutorError::Io(std::io::Error::other("OpenCode server missing stdout"))
        })?;

        let base_url = wait_for_server_url(server_stdout, None).await?;

        Ok(OpencodeServer {
            child: Some(child),
            base_url,
            server_password,
        })
    }

    async fn spawn_inner(
        &self,
        current_dir: &Path,
        prompt: &str,
        resume_session: Option<&str>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let slash_command = OpencodeSlashCommand::parse(prompt);
        let combined_prompt = if slash_command.is_some() {
            prompt.to_string()
        } else {
            self.append_prompt.combine_prompt(prompt)
        };

        let (mut child, server_password) = self.spawn_server_process(current_dir, env).await?;
        let server_stdout = child.inner().stdout.take().ok_or_else(|| {
            ExecutorError::Io(std::io::Error::other("OpenCode server missing stdout"))
        })?;

        let stdout = create_stdout_pipe_writer(&mut child)?;
        let log_writer = LogWriter::new(stdout);

        let (exit_signal_tx, exit_signal_rx) = tokio::sync::oneshot::channel();
        let cancel = tokio_util::sync::CancellationToken::new();

        // Prepare config values that will be moved into the spawned task
        let directory = current_dir.to_string_lossy().to_string();
        let approvals = self.approvals.clone();
        let model = self.model.clone();
        let model_variant = self.variant.clone();
        let agent = self.agent.clone();
        let auto_approve = self.auto_approve;
        let resume_session_id = resume_session.map(|s| s.to_string());
        let models_cache_key = self.compute_models_cache_key();
        let cancel_for_task = cancel.clone();
        let commit_reminder = env.commit_reminder;
        let commit_reminder_prompt = env.commit_reminder_prompt.clone();
        let repo_context = env.repo_context.clone();

        tokio::spawn(async move {
            // Wait for server to print listening URL
            let base_url = match wait_for_server_url(server_stdout, Some(log_writer.clone())).await
            {
                Ok(url) => url,
                Err(err) => {
                    let _ = log_writer
                        .log_error(format!("OpenCode startup error: {err}"))
                        .await;
                    let _ = exit_signal_tx.send(ExecutorExitResult::Failure);
                    return;
                }
            };

            let config = RunConfig {
                base_url,
                directory,
                prompt: combined_prompt,
                resume_session_id,
                model,
                model_variant,
                agent,
                approvals,
                auto_approve,
                server_password,
                models_cache_key,
                commit_reminder,
                commit_reminder_prompt,
                repo_context,
            };

            let result = match slash_command {
                Some(command) => {
                    run_slash_command(config, log_writer.clone(), command, cancel_for_task).await
                }
                None => run_session(config, log_writer.clone(), cancel_for_task).await,
            };
            let exit_result = match result {
                Ok(()) => ExecutorExitResult::Success,
                Err(err) => {
                    let _ = log_writer
                        .log_error(format!("OpenCode executor error: {err}"))
                        .await;
                    ExecutorExitResult::Failure
                }
            };
            let _ = exit_signal_tx.send(exit_result);
        });

        Ok(SpawnedChild {
            child,
            exit_signal: Some(exit_signal_rx),
            cancel: Some(cancel),
        })
    }

    /// Transform raw model data into ModelInfo structs.
    fn transform_models(
        &self,
        models: &std::collections::HashMap<String, ProviderModelInfo>,
        provider_id: &str,
    ) -> Vec<ModelInfo> {
        let mut ordered = models.values().collect::<Vec<_>>();
        ordered.sort_by(|a, b| match (&a.release_date, &b.release_date) {
            (Some(a_date), Some(b_date)) => b_date.cmp(a_date),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => a.name.cmp(&b.name),
        });

        ordered
            .into_iter()
            .map(|m| {
                let reasoning_options = m
                    .variants
                    .as_ref()
                    .map(|variants| ReasoningOption::from_names(variants.keys().cloned()))
                    .unwrap_or_default();

                ModelInfo {
                    id: m.id.clone(),
                    name: m.name.clone(),
                    provider_id: Some(provider_id.to_string()),
                    // 1M-context selection for Anthropic models is intentionally
                    // not advertised here. The Claude executor encodes it via a
                    // `model[1m]` suffix on the CLI `--model` arg, but OpenCode
                    // has no equivalent encoding in its `provider/model`+variant
                    // request shape, and `apply_overrides` does not consume
                    // `context_variant_id`. Exposing variants without runtime
                    // plumbing would be a no-op selector. Wire-up tracked
                    // separately; do not add `context_variants` here until the
                    // execution path exists end-to-end.
                    context_variants: vec![],
                    reasoning_options,
                }
            })
            .collect()
    }
}

fn map_opencode_agents(agents: &[SDKAgentInfo]) -> Vec<AgentInfo> {
    let default_agent_name = if agents
        .iter()
        .any(|a| a.name.eq_ignore_ascii_case("sisyphus"))
    {
        "sisyphus"
    } else {
        "build"
    };

    agents
        .iter()
        .map(|agent| AgentInfo {
            id: agent.name.clone(),
            label: agent.name.to_case(Case::Title),
            description: agent.description.clone(),
            is_default: agent.name.eq_ignore_ascii_case(default_agent_name),
        })
        .collect()
}

fn format_tail(captured: Vec<String>) -> String {
    captured
        .into_iter()
        .rev()
        .take(12)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n")
}

async fn wait_for_server_url(
    stdout: tokio::process::ChildStdout,
    log_writer: Option<LogWriter>,
) -> Result<String, ExecutorError> {
    let mut lines = tokio::io::BufReader::new(stdout).lines();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(180);
    let mut captured: Vec<String> = Vec::new();

    loop {
        if tokio::time::Instant::now() > deadline {
            return Err(ExecutorError::Io(std::io::Error::other(format!(
                "Timed out waiting for OpenCode server to print listening URL.\nServer output tail:\n{}",
                format_tail(captured)
            ))));
        }

        let line = match tokio::time::timeout_at(deadline, lines.next_line()).await {
            Ok(Ok(Some(line))) => line,
            Ok(Ok(None)) => {
                return Err(ExecutorError::Io(std::io::Error::other(format!(
                    "OpenCode server exited before printing listening URL.\nServer output tail:\n{}",
                    format_tail(captured)
                ))));
            }
            Ok(Err(err)) => return Err(ExecutorError::Io(err)),
            Err(_) => continue,
        };

        if let Some(log_writer) = &log_writer {
            log_writer
                .log_event(&OpencodeExecutorEvent::StartupLog {
                    message: line.clone(),
                })
                .await?;
        }
        if captured.len() < 64 {
            captured.push(line.clone());
        }

        if let Some(url) = line.trim().strip_prefix("opencode server listening on ") {
            // Keep draining stdout to avoid backpressure on the server, but don't block startup.
            tokio::spawn(async move {
                let mut lines = tokio::io::BufReader::new(lines.into_inner()).lines();
                while let Ok(Some(_)) = lines.next_line().await {}
            });
            return Ok(url.trim().to_string());
        }
    }
}

fn default_discovered_options() -> crate::executor_discovery::ExecutorDiscoveredOptions {
    use crate::{
        executor_discovery::ExecutorDiscoveredOptions, model_selector::ModelSelectorConfig,
    };

    // Effort tiers shared with the Claude executor (low/medium/high/max).
    let claude_effort_options =
        ReasoningOption::from_names(["low", "medium", "high", "max"].map(String::from));

    // GPT-5.x reasoning tiers — mirrors the Codex executor's xhigh set.
    let codex_xhigh_reasoning_options =
        ReasoningOption::from_names(["low", "medium", "high", "xhigh"].map(String::from));

    ExecutorDiscoveredOptions {
        model_selector: ModelSelectorConfig {
            // Seed the providers alongside the seeded models below. Without
            // this, the frontend (`packages/web-core/src/shared/lib/modelSelector.ts`)
            // sees `hasProviders=false` and persists model selections as bare
            // ids — which the OpenCode SDK's `parse_model` then turns into
            // `ModelSpec { provider_id: <bare id>, model_id: "" }`, an invalid
            // request payload. Pairing the seeded models with their providers
            // keeps the loading-state / fallback UX consistent with what
            // dynamic discovery produces.
            providers: vec![
                ModelProvider {
                    id: "anthropic".to_string(),
                    name: "Anthropic".to_string(),
                },
                ModelProvider {
                    id: "openai".to_string(),
                    name: "OpenAI".to_string(),
                },
                ModelProvider {
                    id: "google".to_string(),
                    name: "Google".to_string(),
                },
            ],
            // Seed the latest models so they show up during discovery (loading
            // state) and as a graceful fallback when the OpenCode server is
            // unavailable. Successful discovery replaces this list with what
            // the configured providers actually expose.
            models: vec![
                ModelInfo {
                    id: "claude-opus-4-7".to_string(),
                    name: "Claude Opus 4.7".to_string(),
                    provider_id: Some("anthropic".to_string()),
                    // 1M context selection is intentionally NOT advertised
                    // (see `transform_models` for the rationale).
                    context_variants: vec![],
                    reasoning_options: claude_effort_options,
                },
                // VIB-62 (Codex) landed `gpt-5.5` as the canonical id for "GPT 5.5".
                // Keep this in sync with codex.rs.
                ModelInfo {
                    id: "gpt-5.5".to_string(),
                    name: "GPT-5.5".to_string(),
                    provider_id: Some("openai".to_string()),
                    context_variants: vec![],
                    reasoning_options: codex_xhigh_reasoning_options,
                },
                // Latest Gemini models (per the user-requested OpenCode-side
                // refresh; the Gemini *CLI* executor is updated separately —
                // see VK issue f415ba48-4875-416a-9f67-4f5749060d02).
                //
                // Provider id is `google` for the direct Gemini API; OpenCode
                // users on Vertex (`google-vertex`) will get their list from
                // dynamic discovery.
                //
                // Only the Gemini 3.1-tier ids that are currently documented
                // on https://ai.google.dev/gemini-api/docs/models are seeded.
                // Notably:
                //   - `gemini-3.1-flash` (without -preview) does not exist;
                //     the actual id is `gemini-3.1-flash-preview`.
                //   - `gemini-3-pro-preview` was shut down 2026-03-09.
                //   - `gemini-3-flash-preview` is no longer separately
                //     documented (subsumed by `gemini-3.1-flash-preview`).
                // Audio (`*-flash-live-preview`), TTS (`*-flash-tts-preview`)
                // and image (`*-flash-image-preview`) variants are out of
                // scope for a coding-agent picker.
                ModelInfo {
                    id: "gemini-3.1-pro-preview".to_string(),
                    name: "Gemini 3.1 Pro Preview".to_string(),
                    provider_id: Some("google".to_string()),
                    context_variants: vec![],
                    reasoning_options: vec![],
                },
                ModelInfo {
                    id: "gemini-3.1-flash-preview".to_string(),
                    name: "Gemini 3.1 Flash Preview".to_string(),
                    provider_id: Some("google".to_string()),
                    context_variants: vec![],
                    reasoning_options: vec![],
                },
                ModelInfo {
                    id: "gemini-3.1-flash-lite-preview".to_string(),
                    name: "Gemini 3.1 Flash-Lite Preview".to_string(),
                    provider_id: Some("google".to_string()),
                    context_variants: vec![],
                    reasoning_options: vec![],
                },
            ],
            default_model: None,
            agents: vec![],
            permissions: vec![PermissionPolicy::Auto, PermissionPolicy::Supervised],
        },
        slash_commands: hardcoded_slash_commands(),
        loading_models: false,
        loading_agents: false,
        loading_slash_commands: false,
        error: None,
    }
}

#[async_trait]
impl StandardCodingAgentExecutor for Opencode {
    fn apply_overrides(&mut self, executor_config: &ExecutorConfig) {
        if let Some(model_id) = &executor_config.model_id {
            self.model = Some(model_id.clone());
        }

        if let Some(agent_id) = &executor_config.agent_id {
            self.agent = Some(agent_id.clone());
        }

        if let Some(permission_policy) = executor_config.permission_policy.clone() {
            self.auto_approve = matches!(permission_policy, PermissionPolicy::Auto);
        }

        if let Some(reasoning_id) = &executor_config.reasoning_id {
            self.variant = Some(reasoning_id.clone());
        }
    }

    fn use_approvals(&mut self, approvals: Arc<dyn ExecutorApprovalService>) {
        self.approvals = Some(approvals);
    }

    async fn spawn(
        &self,
        current_dir: &Path,
        prompt: &str,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let env = setup_permissions_env(self.auto_approve, env);
        let env = setup_compaction_env(self.auto_compact, &env);
        self.spawn_inner(current_dir, prompt, None, &env).await
    }

    async fn spawn_follow_up(
        &self,
        current_dir: &Path,
        prompt: &str,
        session_id: &str,
        _reset_to_message_id: Option<&str>,
        env: &ExecutionEnv,
    ) -> Result<SpawnedChild, ExecutorError> {
        let env = setup_permissions_env(self.auto_approve, env);
        let env = setup_compaction_env(self.auto_compact, &env);
        self.spawn_inner(current_dir, prompt, Some(session_id), &env)
            .await
    }

    fn normalize_logs(
        &self,
        msg_store: Arc<MsgStore>,
        worktree_path: &Path,
    ) -> Vec<tokio::task::JoinHandle<()>> {
        normalize_logs::normalize_logs(msg_store, worktree_path)
    }

    fn default_mcp_config_path(&self) -> Option<std::path::PathBuf> {
        #[cfg(not(windows))]
        {
            let base_dirs = xdg::BaseDirectories::with_prefix("opencode");
            // First try opencode.json, then opencode.jsonc
            base_dirs
                .get_config_file("opencode.json")
                .filter(|p| p.exists())
                .or_else(|| base_dirs.get_config_file("opencode.jsonc"))
        }
        #[cfg(windows)]
        {
            let config_dir = std::env::var("XDG_CONFIG_HOME")
                .map(std::path::PathBuf::from)
                .ok()
                .or_else(|| dirs::home_dir().map(|p| p.join(".config")))
                .map(|p| p.join("opencode"))?;

            let path = Some(config_dir.join("opencode.json"))
                .filter(|p| p.exists())
                .unwrap_or_else(|| config_dir.join("opencode.jsonc"));
            Some(path)
        }
    }

    fn get_availability_info(&self) -> AvailabilityInfo {
        let mcp_config_found = self
            .default_mcp_config_path()
            .map(|p| p.exists())
            .unwrap_or(false);

        // Check multiple installation indicator paths:
        // 1. XDG config dir: $XDG_CONFIG_HOME/opencode
        // 2. XDG data dir: $XDG_DATA_HOME/opencode
        // 3. XDG state dir: $XDG_STATE_HOME/opencode
        // 4. OpenCode CLI home: ~/.opencode
        #[cfg(not(windows))]
        let installation_indicator_found = {
            let base_dirs = xdg::BaseDirectories::with_prefix("opencode");

            let config_dir_exists = base_dirs
                .get_config_home()
                .map(|config| config.exists())
                .unwrap_or(false);

            let data_dir_exists = base_dirs
                .get_data_home()
                .map(|data| data.exists())
                .unwrap_or(false);

            let state_dir_exists = base_dirs
                .get_state_home()
                .map(|state| state.exists())
                .unwrap_or(false);

            config_dir_exists || data_dir_exists || state_dir_exists
        };

        #[cfg(windows)]
        let installation_indicator_found = std::env::var("XDG_CONFIG_HOME")
            .ok()
            .map(std::path::PathBuf::from)
            .and_then(|p| p.join("opencode").exists().then_some(()))
            .or_else(|| {
                dirs::home_dir()
                    .and_then(|p| p.join(".config").join("opencode").exists().then_some(()))
            })
            .is_some();

        let home_opencode_exists = dirs::home_dir()
            .map(|home| home.join(".opencode").exists())
            .unwrap_or(false);

        if mcp_config_found || installation_indicator_found || home_opencode_exists {
            AvailabilityInfo::InstallationFound
        } else {
            AvailabilityInfo::NotFound
        }
    }

    async fn discover_options(
        &self,
        workdir: Option<&Path>,
        repo_path: Option<&Path>,
    ) -> Result<futures::stream::BoxStream<'static, json_patch::Patch>, ExecutorError> {
        use crate::{
            executor_discovery::ExecutorConfigCacheKey, executors::utils::executor_options_cache,
        };

        let cache = executor_options_cache();
        let cmd_key = self.compute_models_cache_key();
        let base_executor = BaseCodingAgent::Opencode;

        let (target_path, initial_options) = if let Some(wd) = workdir {
            let wd_buf = wd.to_path_buf();
            let target_key =
                ExecutorConfigCacheKey::new(Some(&wd_buf), cmd_key.clone(), base_executor);
            if let Some(cached) = cache.get(&target_key) {
                return Ok(Box::pin(futures::stream::once(async move {
                    patch::executor_discovered_options(cached.as_ref().clone().with_loading(false))
                })));
            }
            let provisional = repo_path
                .and_then(|rp| {
                    let rp_buf = rp.to_path_buf();
                    let repo_key =
                        ExecutorConfigCacheKey::new(Some(&rp_buf), cmd_key.clone(), base_executor);
                    cache.get(&repo_key)
                })
                .or_else(|| {
                    let global_key =
                        ExecutorConfigCacheKey::new(None, cmd_key.clone(), base_executor);
                    cache.get(&global_key)
                });
            (
                Some(wd.to_path_buf()),
                provisional
                    .map(|p| p.as_ref().clone().with_loading(true))
                    .unwrap_or_else(|| default_discovered_options().with_loading(true)),
            )
        } else if let Some(rp) = repo_path {
            let rp_buf = rp.to_path_buf();
            let target_key =
                ExecutorConfigCacheKey::new(Some(&rp_buf), cmd_key.clone(), base_executor);
            if let Some(cached) = cache.get(&target_key) {
                return Ok(Box::pin(futures::stream::once(async move {
                    patch::executor_discovered_options(cached.as_ref().clone().with_loading(false))
                })));
            }
            let global_key = ExecutorConfigCacheKey::new(None, cmd_key.clone(), base_executor);
            let provisional = cache.get(&global_key);
            (
                Some(rp.to_path_buf()),
                provisional
                    .map(|p| p.as_ref().clone().with_loading(true))
                    .unwrap_or_else(|| default_discovered_options().with_loading(true)),
            )
        } else {
            let global_key = ExecutorConfigCacheKey::new(None, cmd_key.clone(), base_executor);
            if let Some(cached) = cache.get(&global_key) {
                return Ok(Box::pin(futures::stream::once(async move {
                    patch::executor_discovered_options(cached.as_ref().clone().with_loading(false))
                })));
            }
            (None, default_discovered_options().with_loading(true))
        };

        let initial_patch = patch::executor_discovered_options(initial_options);

        let this = self.clone();
        let cmd_key_for_discovery = cmd_key.clone();

        let discovery_stream = async_stream::stream! {
            let discovery_path = target_path.as_deref().unwrap_or(Path::new(".")).to_path_buf();
            let mut final_options = default_discovered_options();

            let env = ExecutionEnv::new(RepoContext::default(), false, String::new());
            let env = setup_permissions_env(this.auto_approve, &env);

            let server = match this.spawn_server(&discovery_path, &env).await {
                Ok(s) => s,
                Err(e) => {
                    tracing::warn!("Failed to spawn OpenCode server: {}", e);
                    yield patch::discovery_error(e.to_string());
                    return;
                }
            };

            let directory = discovery_path.to_string_lossy();
            let client = match build_authenticated_client(&directory, &server.server_password) {
                Ok(c) => c,
                Err(e) => {
                    tracing::warn!("Failed to build authenticated client: {}", e);
                    yield patch::discovery_error(e.to_string());
                    return;
                }
            };

            let base_url = server.base_url.clone();
            let directory_str = directory.to_string();

            let providers_future = list_providers(&client, &base_url, &directory_str);
            let agents_future = list_agents(&client, &base_url, &directory_str);
            let commands_future = list_commands(&client, &base_url, &directory_str);

            let config_future = async {
                let resp = client
                    .get(format!("{}/config", base_url))
                    .query(&[("directory", &directory_str)])
                    .send()
                    .await
                    .map_err(|e| ExecutorError::Io(std::io::Error::other(format!("HTTP request failed: {e}"))))?;

                if resp.status().is_success() {
                    resp.json::<Config>().await.map_err(|e| {
                        ExecutorError::Io(std::io::Error::other(format!(
                            "Failed to parse config response: {e}"
                        )))
                    })
                } else {
                    Ok(Config { model: None })
                }
            };

            let (providers_result, agents_result, commands_result, config_result) =
                tokio::join!(providers_future, agents_future, commands_future, config_future);

            match providers_result {
                Ok(data) => {
                    models::seed_context_windows_cache(
                        &cmd_key_for_discovery,
                        models::extract_context_windows(&data),
                    );

                    final_options.model_selector.providers = data
                        .all
                        .iter()
                        .filter(|p| data.connected.contains(&p.id))
                        .map(|p| ModelProvider {
                            id: p.id.clone(),
                            name: p.name.clone(),
                        })
                        .collect();

                    final_options.model_selector.models = data
                        .all
                        .iter()
                        .filter(|p| data.connected.contains(&p.id))
                        .flat_map(|p| this.transform_models(&p.models, &p.id))
                        .collect();

                    yield patch::update_providers(final_options.model_selector.providers.clone());
                    yield patch::update_models(final_options.model_selector.models.clone());
                    yield patch::models_loaded();
                }
                Err(e) => {
                    tracing::warn!("Failed to fetch OpenCode providers: {}", e);
                }
            }

            match config_result {
                Ok(config) => {
                    final_options.model_selector.default_model = config.model;
                    yield patch::update_default_model(final_options.model_selector.default_model.clone());
                }
                Err(e) => {
                    tracing::warn!("Failed to fetch OpenCode config: {}", e);
                }
            }

            match agents_result {
                Ok(agents) => {
                    final_options.model_selector.agents = map_opencode_agents(&agents);
                    yield patch::update_agents(final_options.model_selector.agents.clone());
                    yield patch::agents_loaded();
                }
                Err(e) => {
                    tracing::warn!("Failed to fetch OpenCode agents: {}", e);
                }
            }

            match commands_result {
                Ok(commands) => {
                    let defaults = hardcoded_slash_commands();
                    let mut seen: std::collections::HashSet<String> =
                        defaults.iter().map(|cmd| cmd.name.clone()).collect();
                    let discovered: Vec<SlashCommandDescription> = commands
                        .into_iter()
                        .map(|cmd| SlashCommandDescription {
                            name: cmd.name.trim_start_matches('/').to_string(),
                            description: cmd.description,
                        })
                        .filter(|cmd| seen.insert(cmd.name.clone()))
                        .chain(defaults)
                        .collect();
                    final_options.slash_commands = reorder_slash_commands(discovered);
                    yield patch::update_slash_commands(final_options.slash_commands.clone());
                    yield patch::slash_commands_loaded();
                }
                Err(e) => {
                    tracing::warn!("Failed to fetch OpenCode commands: {}", e);
                    final_options.slash_commands = hardcoded_slash_commands();
                    yield patch::update_slash_commands(final_options.slash_commands.clone());
                    yield patch::slash_commands_loaded();
                }
            }

            let cache = executor_options_cache();
            if let Some(path) = &target_path {
                let target_cache_key = ExecutorConfigCacheKey::new(
                    Some(path),
                    cmd_key_for_discovery.clone(),
                    BaseCodingAgent::Opencode,
                );
                cache.put(target_cache_key, final_options.clone());
            }
            let global_cache_key = ExecutorConfigCacheKey::new(
                None,
                cmd_key_for_discovery,
                BaseCodingAgent::Opencode,
            );
            cache.put(global_cache_key, final_options);
        };

        Ok(Box::pin(
            futures::stream::once(async move { initial_patch }).chain(discovery_stream),
        ))
    }

    fn get_preset_options(&self) -> ExecutorConfig {
        ExecutorConfig {
            executor: BaseCodingAgent::Opencode,
            variant: None,
            model_id: self.model.clone(),
            context_variant_id: None,
            agent_id: self.agent.clone(),
            reasoning_id: self.variant.clone(),
            permission_policy: Some(if self.auto_approve {
                PermissionPolicy::Auto
            } else {
                PermissionPolicy::Supervised
            }),
        }
    }
}

fn default_to_true() -> bool {
    true
}

fn setup_permissions_env(auto_approve: bool, env: &ExecutionEnv) -> ExecutionEnv {
    let mut env = env.clone();

    let permissions = match env.get("OPENCODE_PERMISSION") {
        Some(existing) => Some(existing.to_string()),
        None => build_default_permissions(auto_approve),
    };

    if let Some(permissions) = permissions {
        env.insert("OPENCODE_PERMISSION", &permissions);
    }
    env
}

fn build_default_permissions(auto_approve: bool) -> Option<String> {
    if auto_approve {
        None
    } else {
        Some(r#"{"edit":"ask","bash":"ask","webfetch":"ask","doom_loop":"ask","external_directory":"ask","question":"allow"}"#.to_string())
    }
}

fn setup_compaction_env(auto_compact: bool, env: &ExecutionEnv) -> ExecutionEnv {
    if !auto_compact {
        return env.clone();
    }

    let mut env = env.clone();
    let merged = merge_compaction_config(env.get("OPENCODE_CONFIG_CONTENT").map(String::as_str));
    env.insert("OPENCODE_CONFIG_CONTENT", merged);
    env
}

fn merge_compaction_config(existing_json: Option<&str>) -> String {
    let mut config: Map<String, Value> = existing_json
        .and_then(|value| serde_json::from_str(value.trim()).ok())
        .unwrap_or_default();

    let mut compaction = config
        .remove("compaction")
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    compaction.insert("auto".to_string(), Value::Bool(true));
    config.insert("compaction".to_string(), Value::Object(compaction));

    serde_json::to_string(&config).unwrap_or_else(|_| r#"{"compaction":{"auto":true}}"#.to_string())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn make_provider_model(id: &str, name: &str) -> ProviderModelInfo {
        ProviderModelInfo {
            id: id.to_string(),
            name: name.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn transform_models_does_not_advertise_context_variants() {
        // Until OpenCode's runtime can actually consume a context-window
        // selection (apply_overrides / get_preset_options / spawn-side
        // encoding), advertising variants would be a no-op selector. Guard
        // against accidentally re-introducing it.
        let executor = Opencode {
            append_prompt: AppendPrompt::default(),
            model: None,
            variant: None,
            agent: None,
            auto_approve: true,
            auto_compact: true,
            cmd: CmdOverrides::default(),
            approvals: None,
        };

        let mut models = HashMap::new();
        models.insert(
            "claude-opus-4-7-20251102".to_string(),
            make_provider_model("claude-opus-4-7-20251102", "Claude Opus 4.7"),
        );
        models.insert(
            "claude-haiku-4-5-20251001".to_string(),
            make_provider_model("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
        );

        let transformed = executor.transform_models(&models, "anthropic");

        for m in &transformed {
            assert!(
                m.context_variants.is_empty(),
                "OpenCode must not advertise context_variants until runtime supports them (model: {})",
                m.id
            );
            assert_eq!(m.provider_id.as_deref(), Some("anthropic"));
        }
    }

    #[test]
    fn default_options_seed_providers_for_every_seeded_model() {
        // Frontend `parseModelId` (modelSelector.ts) only emits the
        // `provider/model` form when `hasProviders=true`. If we seed models
        // without their providers, picking one during the loading state
        // produces a bare model id that the backend's `parse_model` then
        // turns into an invalid request payload (model_id="").
        let options = default_discovered_options();
        let provider_ids: std::collections::HashSet<&str> = options
            .model_selector
            .providers
            .iter()
            .map(|p| p.id.as_str())
            .collect();

        for model in &options.model_selector.models {
            let provider = model
                .provider_id
                .as_deref()
                .unwrap_or_else(|| panic!("seeded model `{}` is missing provider_id", model.id));
            assert!(
                provider_ids.contains(provider),
                "seeded model `{}` references provider `{}` which is not in the seeded providers list",
                model.id,
                provider
            );
            assert!(
                model.context_variants.is_empty(),
                "seeded model `{}` should not advertise context_variants (no runtime support yet)",
                model.id
            );
        }
    }

    #[test]
    fn default_options_seed_opus_4_7_and_gpt_5_5_and_gemini() {
        let options = default_discovered_options();
        let models = &options.model_selector.models;

        let opus = models
            .iter()
            .find(|m| m.id == "claude-opus-4-7")
            .expect("Opus 4.7 should be seeded in default discovered options");
        assert_eq!(opus.provider_id.as_deref(), Some("anthropic"));

        let gpt = models
            .iter()
            .find(|m| m.id == "gpt-5.5")
            .expect("GPT 5.5 (id `gpt-5.5`) should be seeded in default discovered options");
        assert_eq!(gpt.name, "GPT-5.5");
        assert_eq!(gpt.provider_id.as_deref(), Some("openai"));
        assert!(
            gpt.reasoning_options.iter().any(|r| r.id == "xhigh"),
            "GPT 5.5 must expose the xhigh reasoning tier (Codex parity)"
        );

        // Gemini parity (the Gemini *CLI* executor is updated separately).
        // Only currently-documented direct-API ids are seeded — `gemini-3.1-flash`
        // (without -preview) does not exist, `gemini-3-pro-preview` was shut
        // down 2026-03-09, and `gemini-3-flash-preview` is no longer separately
        // documented.
        let expected_gemini = [
            "gemini-3.1-pro-preview",
            "gemini-3.1-flash-preview",
            "gemini-3.1-flash-lite-preview",
        ];
        for expected in expected_gemini {
            let gemini = models
                .iter()
                .find(|m| m.id == expected)
                .unwrap_or_else(|| panic!("Gemini model `{expected}` should be seeded"));
            assert_eq!(
                gemini.provider_id.as_deref(),
                Some("google"),
                "Gemini model `{expected}` must point at the `google` provider"
            );
        }

        // Negative guard: do NOT re-introduce the shut-down or non-existent ids.
        for forbidden in [
            "gemini-3.1-flash",     // never existed; correct id is `-preview`
            "gemini-3-pro-preview", // shut down 2026-03-09
            "gemini-3-flash-preview",
        ] {
            assert!(
                !models.iter().any(|m| m.id == forbidden),
                "Gemini model `{forbidden}` must not be seeded — it is unavailable on the direct Google API"
            );
        }
    }
}
