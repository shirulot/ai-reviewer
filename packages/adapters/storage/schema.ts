/**
 * SQLite 数据库迁移脚本（ADR-003）
 * 使用外键约束与 WAL 模式管理结构化审阅业务状态，与私有 CAS 源码内容解耦。
 */

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const SQLITE_MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'init_core_review_tables',
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        disable_snapshot_persistence INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS repositories (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL UNIQUE,
        git_common_dir TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS worktrees (
        id TEXT PRIMARY KEY,
        repository_id TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        branch_name TEXT,
        last_head_oid TEXT,
        is_main INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY (repository_id) REFERENCES repositories(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS workspace_zone_configs (
        repository_id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (repository_id) REFERENCES repositories(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS review_sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        task_scope_json TEXT NOT NULL,
        policy_snapshot_json TEXT NOT NULL,
        human_verdict TEXT NOT NULL DEFAULT 'in_progress',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS target_snapshots (
        id TEXT PRIMARY KEY,
        target_id TEXT NOT NULL,
        repository_id TEXT NOT NULL,
        worktree_id TEXT NOT NULL,
        label TEXT NOT NULL,
        head_oid TEXT,
        branch_name TEXT,
        index_entries_json TEXT NOT NULL,
        working_entries_json TEXT NOT NULL,
        referenced_hashes_json TEXT NOT NULL,
        has_pre_existing_dirty INTEGER NOT NULL DEFAULT 0,
        incomplete_reason TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_targets (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        repository_id TEXT NOT NULL,
        worktree_id TEXT NOT NULL,
        worktree_path TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'mutable',
        baseline_snapshot_id TEXT NOT NULL,
        baseline_head_oid TEXT,
        FOREIGN KEY (session_id) REFERENCES review_sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (repository_id) REFERENCES repositories(id) ON DELETE CASCADE,
        FOREIGN KEY (worktree_id) REFERENCES worktrees(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS review_rounds (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        round_number INTEGER NOT NULL,
        target_id TEXT NOT NULL,
        snapshot_id TEXT NOT NULL,
        previous_snapshot_id TEXT,
        baseline_drift INTEGER NOT NULL DEFAULT 0,
        baseline_drift_detail TEXT,
        policy_changed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES review_sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (target_id) REFERENCES session_targets(id) ON DELETE CASCADE,
        FOREIGN KEY (snapshot_id) REFERENCES target_snapshots(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS review_decisions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        round_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        file_path TEXT NOT NULL,
        status TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        content_fingerprint TEXT NOT NULL,
        anchor_status TEXT NOT NULL DEFAULT 'exact',
        updated_at TEXT NOT NULL,
        UNIQUE(session_id, round_id, target_id, file_path),
        FOREIGN KEY (session_id) REFERENCES review_sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (round_id) REFERENCES review_rounds(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS rework_items (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        round_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        block_id TEXT,
        file_path TEXT,
        line_range TEXT,
        reason_category TEXT NOT NULL,
        instruction TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES review_sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (round_id) REFERENCES review_rounds(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_rounds_session ON review_rounds(session_id, round_number);
      CREATE INDEX IF NOT EXISTS idx_decisions_lookup ON review_decisions(session_id, target_id, file_path);
      CREATE INDEX IF NOT EXISTS idx_rework_session ON rework_items(session_id, status);
      CREATE INDEX IF NOT EXISTS idx_snapshots_repo ON target_snapshots(repository_id);
    `,
  },
  {
    version: 2,
    name: 'add_finding_states_table',
    sql: `
      CREATE TABLE IF NOT EXISTS finding_states (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        round_id TEXT NOT NULL,
        anchor_key TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        file_path TEXT NOT NULL,
        symbol_path TEXT,
        normalized_snippet_hash TEXT NOT NULL,
        context_hash TEXT NOT NULL,
        line_number INTEGER,
        lifecycle_status TEXT NOT NULL,
        human_note TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        UNIQUE(session_id, round_id, anchor_key),
        FOREIGN KEY (session_id) REFERENCES review_sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (round_id) REFERENCES review_rounds(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_finding_states_session ON finding_states(session_id, round_id);
    `,
  },
  {
    version: 3,
    name: 'add_semantic_reports_and_llm_usage',
    sql: `
      CREATE TABLE IF NOT EXISTS semantic_reports (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        round_id TEXT NOT NULL,
        source TEXT NOT NULL,
        stale_status TEXT NOT NULL DEFAULT 'fresh',
        stale_reason TEXT,
        unverified_path_count INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES review_sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (round_id) REFERENCES review_rounds(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS llm_usage_ledger (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_usd REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES review_sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_semantic_reports_session ON semantic_reports(session_id, imported_at);
      CREATE INDEX IF NOT EXISTS idx_llm_usage_session ON llm_usage_ledger(session_id);
    `,
  },
  {
    version: 4,
    name: 'add_requirement_docs_and_revisions',
    sql: `
      CREATE TABLE IF NOT EXISTS requirement_docs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        repository_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        current_version INTEGER NOT NULL DEFAULT 1,
        repo_archive_rel_path TEXT,
        local_archive_file_path TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (repository_id) REFERENCES repositories(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS requirement_revisions (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        change_kind TEXT NOT NULL,
        change_reason TEXT NOT NULL DEFAULT '',
        raw_input_text TEXT NOT NULL DEFAULT '',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        spec_json TEXT NOT NULL,
        cli_tool_id TEXT NOT NULL,
        cli_tool_label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(doc_id, version),
        FOREIGN KEY (doc_id) REFERENCES requirement_docs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_req_docs_repo ON requirement_docs(repository_id, updated_at);
      CREATE INDEX IF NOT EXISTS idx_req_revisions_doc ON requirement_revisions(doc_id, version);
    `,
  },
];
