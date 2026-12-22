/**
 * SQLite 业务存储核心（基于 Electron 36 / Node 22+ 原生 node:sqlite）
 * 严格执行外键约束、WAL 模式、原子事务与 CAS 引用收集。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  HumanVerdict,
  PolicySnapshot,
  Repository,
  RequirementDoc,
  RequirementRevision,
  RequirementSourceAttachment,
  ReviewDecision,
  ReviewRound,
  ReviewSession,
  ReworkItem,
  SessionLlmUsageSummary,
  SessionTarget,
  SnapshotEntry,
  StoredFindingState,
  StoredSemanticReport,
  StructuredRequirementSpec,
  TargetSnapshot,
  TaskScope,
  Workspace,
  Worktree,
  ZoneConfigV1,
} from '@core/domain/types';
import { SQLITE_MIGRATIONS } from './schema';

function extractReferencedHashes(snapshot: TargetSnapshot): string[] {
  const hashes = new Set<string>();
  const collect = (entries: SnapshotEntry[]) => {
    for (const e of entries) {
      if (e.contentHash) hashes.add(e.contentHash);
    }
  };
  collect(snapshot.indexEntries);
  collect(snapshot.workingEntries);
  return Array.from(hashes);
}

export class ReviewDatabaseCore {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.runMigrations();
  }

  private runMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const appliedRows = this.db
      .prepare('SELECT version FROM schema_migrations')
      .all() as Array<{ version: number }>;
    const applied = new Set(appliedRows.map((r) => r.version));

    for (const migration of SQLITE_MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      this.inTransaction(() => {
        this.db.exec(migration.sql);
        this.db
          .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
          .run(migration.version, migration.name, new Date().toISOString());
      });
    }
  }

  private inTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  /** 注册或返回已存在的 Workspace + Repository + Worktree */
  upsertWorkspaceAndRepo(params: {
    workspace: Workspace;
    repository: Repository;
    worktree: Worktree;
  }): { workspace: Workspace; repository: Repository; worktree: Worktree } {
    return this.inTransaction(() => {
      const existingRepo = this.db
        .prepare('SELECT * FROM repositories WHERE root_path = ?')
        .get(params.repository.rootPath) as Record<string, unknown> | undefined;

      if (existingRepo) {
        const ws = this.getWorkspaceById(String(existingRepo.workspace_id))!;
        const repo = this.mapRepository(existingRepo);

        const existingWt = this.db
          .prepare('SELECT * FROM worktrees WHERE path = ?')
          .get(params.worktree.path) as Record<string, unknown> | undefined;

        if (existingWt) {
          this.db
            .prepare('UPDATE worktrees SET branch_name = ?, last_head_oid = ? WHERE id = ?')
            .run(params.worktree.branchName, params.worktree.lastHeadOid, String(existingWt.id));
          return {
            workspace: ws,
            repository: repo,
            worktree: {
              ...this.mapWorktree(existingWt),
              branchName: params.worktree.branchName,
              lastHeadOid: params.worktree.lastHeadOid,
            },
          };
        }

        this.db
          .prepare(
            'INSERT INTO worktrees (id, repository_id, path, branch_name, last_head_oid, is_main) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(
            params.worktree.id,
            repo.id,
            params.worktree.path,
            params.worktree.branchName,
            params.worktree.lastHeadOid,
            params.worktree.isMain ? 1 : 0,
          );
        return { workspace: ws, repository: repo, worktree: { ...params.worktree, repositoryId: repo.id } };
      }

      this.db
        .prepare(
          'INSERT INTO workspaces (id, name, disable_snapshot_persistence, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          params.workspace.id,
          params.workspace.name,
          params.workspace.disableSnapshotPersistence ? 1 : 0,
          params.workspace.createdAt,
          params.workspace.updatedAt,
        );

      this.db
        .prepare(
          'INSERT INTO repositories (id, workspace_id, name, root_path, git_common_dir, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(
          params.repository.id,
          params.workspace.id,
          params.repository.name,
          params.repository.rootPath,
          params.repository.gitCommonDir,
          params.repository.createdAt,
        );

      this.db
        .prepare(
          'INSERT INTO worktrees (id, repository_id, path, branch_name, last_head_oid, is_main) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(
          params.worktree.id,
          params.repository.id,
          params.worktree.path,
          params.worktree.branchName,
          params.worktree.lastHeadOid,
          params.worktree.isMain ? 1 : 0,
        );

      return params;
    });
  }

  listWorkspaces(): Array<{ workspace: Workspace; repository: Repository; latestSessionId?: string }> {
    const rows = this.db
      .prepare(`
        SELECT w.id as w_id, w.name as w_name, w.disable_snapshot_persistence, w.created_at as w_created, w.updated_at as w_updated,
               r.id as r_id, r.workspace_id, r.name as r_name, r.root_path, r.git_common_dir, r.created_at as r_created,
               (SELECT s.id FROM review_sessions s WHERE s.workspace_id = w.id ORDER BY s.updated_at DESC LIMIT 1) as latest_session_id
        FROM workspaces w
        JOIN repositories r ON r.workspace_id = w.id
        ORDER BY w.updated_at DESC
      `)
      .all() as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      workspace: {
        id: String(row.w_id),
        name: String(row.w_name),
        disableSnapshotPersistence: Number(row.disable_snapshot_persistence) === 1,
        createdAt: String(row.w_created),
        updatedAt: String(row.w_updated),
      },
      repository: {
        id: String(row.r_id),
        workspaceId: String(row.workspace_id),
        name: String(row.r_name),
        rootPath: String(row.root_path),
        gitCommonDir: String(row.git_common_dir),
        createdAt: String(row.r_created),
      },
      latestSessionId: row.latest_session_id ? String(row.latest_session_id) : undefined,
    }));
  }

  getWorkspaceById(id: string): Workspace | null {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      name: String(row.name),
      disableSnapshotPersistence: Number(row.disable_snapshot_persistence) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  getRepositoryById(id: string): Repository | null {
    const row = this.db.prepare('SELECT * FROM repositories WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapRepository(row) : null;
  }

  getMainWorktreeByRepoId(repoId: string): Worktree | null {
    const row = this.db
      .prepare('SELECT * FROM worktrees WHERE repository_id = ? ORDER BY is_main DESC LIMIT 1')
      .get(repoId) as Record<string, unknown> | undefined;
    return row ? this.mapWorktree(row) : null;
  }

  toggleWorkspacePersistence(workspaceId: string, disablePersistence: boolean): Workspace {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE workspaces SET disable_snapshot_persistence = ?, updated_at = ? WHERE id = ?')
      .run(disablePersistence ? 1 : 0, now, workspaceId);
    const updated = this.getWorkspaceById(workspaceId);
    if (!updated) throw new Error(`Workspace 不存在: ${workspaceId}`);
    return updated;
  }

  getLocalZoneConfig(repositoryId: string): ZoneConfigV1 | null {
    const row = this.db
      .prepare('SELECT config_json FROM workspace_zone_configs WHERE repository_id = ?')
      .get(repositoryId) as { config_json: string } | undefined;
    return row ? (JSON.parse(row.config_json) as ZoneConfigV1) : null;
  }

  saveLocalZoneConfig(repositoryId: string, config: ZoneConfigV1): void {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO workspace_zone_configs (repository_id, config_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(repository_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at
      `)
      .run(repositoryId, JSON.stringify(config), now);
  }

  /** 原子创建一次 ReviewSession + 基线快照 S0 + 首个目标 + 第一轮 R1 */
  createSessionWithInitialRound(params: {
    session: ReviewSession;
    target: SessionTarget;
    baselineSnapshot: TargetSnapshot;
    round1Snapshot: TargetSnapshot;
    round1: ReviewRound;
  }): void {
    this.inTransaction(() => {
      this.insertSnapshotStmt(params.baselineSnapshot);
      if (params.round1Snapshot.id !== params.baselineSnapshot.id) {
        this.insertSnapshotStmt(params.round1Snapshot);
      }

      this.db
        .prepare(`
          INSERT INTO review_sessions (id, workspace_id, title, task_scope_json, policy_snapshot_json, human_verdict, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          params.session.id,
          params.session.workspaceId,
          params.session.title,
          JSON.stringify(params.session.taskScope),
          JSON.stringify(params.session.policySnapshot),
          params.session.humanVerdict,
          params.session.createdAt,
          params.session.updatedAt,
        );

      this.db
        .prepare(`
          INSERT INTO session_targets (id, session_id, repository_id, worktree_id, worktree_path, role, baseline_snapshot_id, baseline_head_oid)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          params.target.id,
          params.target.sessionId,
          params.target.repositoryId,
          params.target.worktreeId,
          params.target.worktreePath,
          params.target.role,
          params.target.baselineSnapshotId,
          params.target.baselineHeadOid,
        );

      this.insertRoundStmt(params.round1);

      this.db
        .prepare('UPDATE workspaces SET updated_at = ? WHERE id = ?')
        .run(params.session.updatedAt, params.session.workspaceId);
    });
  }

  appendRound(params: { snapshot: TargetSnapshot; round: ReviewRound }): void {
    this.inTransaction(() => {
      this.insertSnapshotStmt(params.snapshot);
      this.insertRoundStmt(params.round);
      this.db
        .prepare('UPDATE review_sessions SET updated_at = ? WHERE id = ?')
        .run(params.round.createdAt, params.round.sessionId);
    });
  }

  private insertSnapshotStmt(snapshot: TargetSnapshot): void {
    this.db
      .prepare(`
        INSERT INTO target_snapshots (
          id, target_id, repository_id, worktree_id, label, head_oid, branch_name,
          index_entries_json, working_entries_json, referenced_hashes_json,
          has_pre_existing_dirty, incomplete_reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        snapshot.id,
        snapshot.targetId,
        snapshot.repositoryId,
        snapshot.worktreeId,
        snapshot.label,
        snapshot.headOid,
        snapshot.branchName,
        JSON.stringify(snapshot.indexEntries),
        JSON.stringify(snapshot.workingEntries),
        JSON.stringify(extractReferencedHashes(snapshot)),
        snapshot.hasPreExistingDirty ? 1 : 0,
        snapshot.incompleteReason ?? null,
        snapshot.createdAt,
      );
  }

  private insertRoundStmt(round: ReviewRound): void {
    this.db
      .prepare(`
        INSERT INTO review_rounds (
          id, session_id, round_number, target_id, snapshot_id, previous_snapshot_id,
          baseline_drift, baseline_drift_detail, policy_changed, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        round.id,
        round.sessionId,
        round.roundNumber,
        round.targetId,
        round.snapshotId,
        round.previousSnapshotId,
        round.baselineDrift ? 1 : 0,
        round.baselineDriftDetail ?? null,
        round.policyChanged ? 1 : 0,
        round.createdAt,
      );
  }

  getSessionBundle(sessionId: string): {
    workspace: Workspace;
    repository: Repository;
    session: ReviewSession;
    target: SessionTarget;
    rounds: ReviewRound[];
  } | null {
    const sRow = this.db.prepare('SELECT * FROM review_sessions WHERE id = ?').get(sessionId) as
      | Record<string, unknown>
      | undefined;
    if (!sRow) return null;

    const session: ReviewSession = {
      id: String(sRow.id),
      workspaceId: String(sRow.workspace_id),
      title: String(sRow.title),
      taskScope: JSON.parse(String(sRow.task_scope_json)) as TaskScope,
      policySnapshot: JSON.parse(String(sRow.policy_snapshot_json)) as PolicySnapshot,
      humanVerdict: String(sRow.human_verdict) as HumanVerdict,
      createdAt: String(sRow.created_at),
      updatedAt: String(sRow.updated_at),
    };

    const workspace = this.getWorkspaceById(session.workspaceId);
    if (!workspace) return null;

    const tRow = this.db
      .prepare('SELECT * FROM session_targets WHERE session_id = ? LIMIT 1')
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!tRow) return null;

    const target: SessionTarget = {
      id: String(tRow.id),
      sessionId: String(tRow.session_id),
      repositoryId: String(tRow.repository_id),
      worktreeId: String(tRow.worktree_id),
      worktreePath: String(tRow.worktree_path),
      role: String(tRow.role) as SessionTarget['role'],
      baselineSnapshotId: String(tRow.baseline_snapshot_id),
      baselineHeadOid: tRow.baseline_head_oid ? String(tRow.baseline_head_oid) : null,
    };

    const repository = this.getRepositoryById(target.repositoryId);
    if (!repository) return null;

    const rRows = this.db
      .prepare('SELECT * FROM review_rounds WHERE session_id = ? ORDER BY round_number ASC')
      .all(sessionId) as Array<Record<string, unknown>>;

    const rounds: ReviewRound[] = rRows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      roundNumber: Number(r.round_number),
      targetId: String(r.target_id),
      snapshotId: String(r.snapshot_id),
      previousSnapshotId: r.previous_snapshot_id ? String(r.previous_snapshot_id) : null,
      baselineDrift: Number(r.baseline_drift) === 1,
      baselineDriftDetail: r.baseline_drift_detail ? String(r.baseline_drift_detail) : undefined,
      policyChanged: Number(r.policy_changed) === 1,
      createdAt: String(r.created_at),
    }));

    return { workspace, repository, session, target, rounds };
  }

  getSnapshotById(snapshotId: string): TargetSnapshot | null {
    const row = this.db.prepare('SELECT * FROM target_snapshots WHERE id = ?').get(snapshotId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      targetId: String(row.target_id),
      repositoryId: String(row.repository_id),
      worktreeId: String(row.worktree_id),
      label: String(row.label),
      headOid: row.head_oid ? String(row.head_oid) : null,
      branchName: row.branch_name ? String(row.branch_name) : null,
      indexEntries: JSON.parse(String(row.index_entries_json)) as SnapshotEntry[],
      workingEntries: JSON.parse(String(row.working_entries_json)) as SnapshotEntry[],
      hasPreExistingDirty: Number(row.has_pre_existing_dirty) === 1,
      incompleteReason: row.incomplete_reason ? String(row.incomplete_reason) : undefined,
      createdAt: String(row.created_at),
    };
  }

  updateTaskScope(sessionId: string, taskScope: TaskScope): void {
    this.db
      .prepare('UPDATE review_sessions SET task_scope_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(taskScope), new Date().toISOString(), sessionId);
  }

  updateSessionPolicySnapshot(sessionId: string, policySnapshot: PolicySnapshot): void {
    this.db
      .prepare('UPDATE review_sessions SET policy_snapshot_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(policySnapshot), new Date().toISOString(), sessionId);
  }

  updateHumanVerdict(sessionId: string, verdict: HumanVerdict): void {
    this.db
      .prepare('UPDATE review_sessions SET human_verdict = ?, updated_at = ? WHERE id = ?')
      .run(verdict, new Date().toISOString(), sessionId);
  }

  upsertDecision(decision: ReviewDecision): void {
    this.inTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO review_decisions (
            id, session_id, round_id, target_id, file_path, status, note,
            content_fingerprint, anchor_status, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(session_id, round_id, target_id, file_path) DO UPDATE SET
            status = excluded.status,
            note = excluded.note,
            content_fingerprint = excluded.content_fingerprint,
            anchor_status = excluded.anchor_status,
            updated_at = excluded.updated_at
        `)
        .run(
          decision.id,
          decision.sessionId,
          decision.roundId,
          decision.targetId,
          decision.filePath,
          decision.status,
          decision.note,
          decision.contentFingerprint,
          decision.anchorStatus,
          decision.updatedAt,
        );

      this.db
        .prepare('UPDATE review_sessions SET updated_at = ? WHERE id = ?')
        .run(decision.updatedAt, decision.sessionId);
    });
  }

  listSessionDecisions(sessionId: string): ReviewDecision[] {
    const rows = this.db
      .prepare('SELECT * FROM review_decisions WHERE session_id = ? ORDER BY updated_at ASC')
      .all(sessionId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      roundId: String(r.round_id),
      targetId: String(r.target_id),
      filePath: String(r.file_path),
      status: String(r.status) as ReviewDecision['status'],
      note: String(r.note),
      contentFingerprint: String(r.content_fingerprint),
      anchorStatus: String(r.anchor_status) as ReviewDecision['anchorStatus'],
      updatedAt: String(r.updated_at),
    }));
  }

  addReworkItem(item: ReworkItem): void {
    this.inTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO rework_items (
            id, session_id, round_id, target_id, block_id, file_path, line_range,
            reason_category, instruction, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          item.id,
          item.sessionId,
          item.roundId,
          item.targetId,
          item.blockId,
          item.filePath,
          item.lineRange ?? null,
          item.reasonCategory,
          item.instruction,
          item.status,
          item.createdAt,
        );
      this.db
        .prepare('UPDATE review_sessions SET updated_at = ? WHERE id = ?')
        .run(item.createdAt, item.sessionId);
    });
  }

  removeReworkItem(reworkItemId: string): void {
    this.db.prepare('DELETE FROM rework_items WHERE id = ?').run(reworkItemId);
  }

  /** 批量提交 AI 修改落盘后，将本会话待处理的修改池条目统一标记为已解决，避免下次重复提交 */
  markOpenReworkItemsResolved(sessionId: string): void {
    this.db
      .prepare("UPDATE rework_items SET status = 'resolved' WHERE session_id = ? AND status != 'resolved'")
      .run(sessionId);
  }

  listReworkItems(sessionId: string): ReworkItem[] {
    const rows = this.db
      .prepare('SELECT * FROM rework_items WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      roundId: String(r.round_id),
      targetId: String(r.target_id),
      blockId: r.block_id ? String(r.block_id) : null,
      filePath: r.file_path ? String(r.file_path) : null,
      lineRange: r.line_range ? String(r.line_range) : undefined,
      reasonCategory: String(r.reason_category) as ReworkItem['reasonCategory'],
      instruction: String(r.instruction),
      status: String(r.status) as ReworkItem['status'],
      createdAt: String(r.created_at),
    }));
  }

  upsertFindingState(state: StoredFindingState): void {
    this.inTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO finding_states (
            id, session_id, round_id, anchor_key, rule_id, target_id, file_path,
            symbol_path, normalized_snippet_hash, context_hash, line_number,
            lifecycle_status, human_note, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(session_id, round_id, anchor_key) DO UPDATE SET
            line_number = excluded.line_number,
            lifecycle_status = excluded.lifecycle_status,
            human_note = excluded.human_note,
            updated_at = excluded.updated_at
        `)
        .run(
          state.id,
          state.sessionId,
          state.roundId,
          state.anchorKey,
          state.ruleId,
          state.targetId,
          state.filePath,
          state.symbolPath ?? null,
          state.normalizedSnippetHash,
          state.contextHash,
          state.lineNumber ?? null,
          state.lifecycleStatus,
          state.humanNote,
          state.updatedAt,
        );

      this.db
        .prepare('UPDATE review_sessions SET updated_at = ? WHERE id = ?')
        .run(state.updatedAt, state.sessionId);
    });
  }

  listSessionFindingStates(sessionId: string): StoredFindingState[] {
    const rows = this.db
      .prepare('SELECT * FROM finding_states WHERE session_id = ? ORDER BY updated_at ASC')
      .all(sessionId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      roundId: String(r.round_id),
      anchorKey: String(r.anchor_key),
      ruleId: String(r.rule_id),
      targetId: String(r.target_id),
      filePath: String(r.file_path),
      symbolPath: r.symbol_path ? String(r.symbol_path) : undefined,
      normalizedSnippetHash: String(r.normalized_snippet_hash),
      contextHash: String(r.context_hash),
      lineNumber: r.line_number != null ? Number(r.line_number) : undefined,
      lifecycleStatus: String(r.lifecycle_status) as StoredFindingState['lifecycleStatus'],
      humanNote: String(r.human_note),
      updatedAt: String(r.updated_at),
    }));
  }

  saveSemanticReport(report: StoredSemanticReport): void {
    this.inTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO semantic_reports (
            id, session_id, round_id, source, stale_status, stale_reason,
            unverified_path_count, payload_json, imported_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            stale_status = excluded.stale_status,
            stale_reason = excluded.stale_reason,
            unverified_path_count = excluded.unverified_path_count,
            payload_json = excluded.payload_json
        `)
        .run(
          report.id,
          report.sessionId,
          report.roundId,
          report.source,
          report.staleStatus,
          report.staleReason ?? null,
          report.unverifiedPathCount,
          JSON.stringify(report.payload),
          report.importedAt,
        );
      this.db
        .prepare('UPDATE review_sessions SET updated_at = ? WHERE id = ?')
        .run(report.importedAt, report.sessionId);
    });
  }

  getLatestSemanticReport(sessionId: string): StoredSemanticReport | null {
    const r = this.db
      .prepare('SELECT * FROM semantic_reports WHERE session_id = ? ORDER BY imported_at DESC LIMIT 1')
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      sessionId: String(r.session_id),
      roundId: String(r.round_id),
      source: String(r.source) as StoredSemanticReport['source'],
      staleStatus: String(r.stale_status) as StoredSemanticReport['staleStatus'],
      staleReason: r.stale_reason ? String(r.stale_reason) : undefined,
      unverifiedPathCount: Number(r.unverified_path_count),
      payload: JSON.parse(String(r.payload_json)),
      importedAt: String(r.imported_at),
    };
  }

  getSemanticReportById(reportId: string): StoredSemanticReport | null {
    const r = this.db
      .prepare('SELECT * FROM semantic_reports WHERE id = ?')
      .get(reportId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      sessionId: String(r.session_id),
      roundId: String(r.round_id),
      source: String(r.source) as StoredSemanticReport['source'],
      staleStatus: String(r.stale_status) as StoredSemanticReport['staleStatus'],
      staleReason: r.stale_reason ? String(r.stale_reason) : undefined,
      unverifiedPathCount: Number(r.unverified_path_count),
      payload: JSON.parse(String(r.payload_json)),
      importedAt: String(r.imported_at),
    };
  }

  recordLlmUsage(entry: {
    id: string;
    sessionId: string;
    providerId: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    estimatedUsd: number;
    createdAt: string;
  }): void {
    this.db
      .prepare(`
        INSERT INTO llm_usage_ledger (
          id, session_id, provider_id, model, input_tokens, output_tokens, estimated_usd, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        entry.id,
        entry.sessionId,
        entry.providerId,
        entry.model,
        entry.inputTokens,
        entry.outputTokens,
        entry.estimatedUsd,
        entry.createdAt,
      );
  }

  getSessionLlmUsage(sessionId: string): SessionLlmUsageSummary {
    const row = this.db
      .prepare(`
        SELECT COUNT(*) as req_count,
               COALESCE(SUM(input_tokens), 0) as in_tok,
               COALESCE(SUM(output_tokens), 0) as out_tok,
               COALESCE(SUM(estimated_usd), 0) as total_usd
        FROM llm_usage_ledger
        WHERE session_id = ?
      `)
      .get(sessionId) as Record<string, unknown>;
    return {
      requestCount: Number(row.req_count ?? 0),
      totalInputTokens: Number(row.in_tok ?? 0),
      totalOutputTokens: Number(row.out_tok ?? 0),
      totalEstimatedUsd: Number(Number(row.total_usd ?? 0).toFixed(5)),
    };
  }

  /** 清理某个 Workspace 下已非最新的历史 Session 与快照，并返回仍被引用的全部 CAS 哈希用于 GC */
  cleanupWorkspaceHistory(workspaceId: string): Set<string> {
    this.inTransaction(() => {
      const latest = this.db
        .prepare('SELECT id FROM review_sessions WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 1')
        .get(workspaceId) as { id: string } | undefined;

      if (latest) {
        this.db
          .prepare('DELETE FROM review_sessions WHERE workspace_id = ? AND id != ?')
          .run(workspaceId, latest.id);
      }

      // 删除不再被任何 target 或 round 引用的孤立快照记录
      this.db.exec(`
        DELETE FROM target_snapshots
        WHERE id NOT IN (SELECT baseline_snapshot_id FROM session_targets)
          AND id NOT IN (SELECT snapshot_id FROM review_rounds)
      `);
    });

    return this.getAllReferencedCasHashes();
  }

  getAllReferencedCasHashes(): Set<string> {
    const rows = this.db
      .prepare('SELECT referenced_hashes_json FROM target_snapshots')
      .all() as Array<{ referenced_hashes_json: string }>;
    const hashes = new Set<string>();
    for (const row of rows) {
      const parsed = JSON.parse(row.referenced_hashes_json) as string[];
      for (const h of parsed) hashes.add(h);
    }
    return hashes;
  }

  getBasicCounts(): { sessionCount: number; snapshotCount: number } {
    const s = this.db.prepare('SELECT COUNT(*) as c FROM review_sessions').get() as { c: number };
    const sn = this.db.prepare('SELECT COUNT(*) as c FROM target_snapshots').get() as { c: number };
    return { sessionCount: Number(s.c), snapshotCount: Number(sn.c) };
  }

  /* ==================== 需求文档留档与版本历史 CRUD ==================== */

  /** 原子写入需求主档及其新增版本快照（初次整理或中途变更同步） */
  saveRequirementDocWithRevision(params: { doc: RequirementDoc; revision: RequirementRevision }): void {
    const { doc, revision } = params;
    this.inTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO requirement_docs (
            id, workspace_id, repository_id, slug, title, status, current_version,
            repo_archive_rel_path, local_archive_file_path, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            status = excluded.status,
            current_version = excluded.current_version,
            repo_archive_rel_path = excluded.repo_archive_rel_path,
            local_archive_file_path = excluded.local_archive_file_path,
            updated_at = excluded.updated_at
        `)
        .run(
          doc.id,
          doc.workspaceId,
          doc.repositoryId,
          doc.slug,
          doc.title,
          doc.status,
          doc.currentVersion,
          doc.repoArchiveRelPath,
          doc.localArchiveFilePath,
          doc.createdAt,
          doc.updatedAt,
        );

      this.db
        .prepare(`
          INSERT INTO requirement_revisions (
            id, doc_id, version, change_kind, change_reason, raw_input_text,
            attachments_json, spec_json, cli_tool_id, cli_tool_label, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          revision.id,
          revision.docId,
          revision.version,
          revision.changeKind,
          revision.changeReason,
          revision.rawInputText,
          JSON.stringify(revision.attachments),
          JSON.stringify(revision.spec),
          revision.cliToolId,
          revision.cliToolLabel,
          revision.createdAt,
        );
    });
  }

  updateRequirementDocMeta(params: {
    docId: string;
    title?: string;
    status?: RequirementDoc['status'];
    repoArchiveRelPath?: string | null;
    localArchiveFilePath?: string;
    updatedAt: string;
  }): void {
    const existing = this.getRequirementDocById(params.docId);
    if (!existing) throw new Error(`未找到需求档案: ${params.docId}`);
    this.db
      .prepare(`
        UPDATE requirement_docs
        SET title = ?, status = ?, repo_archive_rel_path = ?, local_archive_file_path = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        params.title ?? existing.title,
        params.status ?? existing.status,
        params.repoArchiveRelPath !== undefined ? params.repoArchiveRelPath : existing.repoArchiveRelPath,
        params.localArchiveFilePath ?? existing.localArchiveFilePath,
        params.updatedAt,
        params.docId,
      );
  }

  listRequirementDocsByRepo(repositoryId: string): RequirementDoc[] {
    const rows = this.db
      .prepare('SELECT * FROM requirement_docs WHERE repository_id = ? ORDER BY updated_at DESC')
      .all(repositoryId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRequirementDoc(r));
  }

  getRequirementDocById(docId: string): RequirementDoc | null {
    const row = this.db
      .prepare('SELECT * FROM requirement_docs WHERE id = ?')
      .get(docId) as Record<string, unknown> | undefined;
    return row ? this.mapRequirementDoc(row) : null;
  }

  listRequirementRevisions(docId: string): RequirementRevision[] {
    const rows = this.db
      .prepare('SELECT * FROM requirement_revisions WHERE doc_id = ? ORDER BY version ASC')
      .all(docId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRequirementRevision(r));
  }

  deleteRequirementDoc(docId: string): void {
    this.db.prepare('DELETE FROM requirement_docs WHERE id = ?').run(docId);
  }

  private mapRequirementDoc(row: Record<string, unknown>): RequirementDoc {
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      repositoryId: String(row.repository_id),
      slug: String(row.slug),
      title: String(row.title),
      status: String(row.status) as RequirementDoc['status'],
      currentVersion: Number(row.current_version),
      repoArchiveRelPath: row.repo_archive_rel_path ? String(row.repo_archive_rel_path) : null,
      localArchiveFilePath: String(row.local_archive_file_path),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private mapRequirementRevision(row: Record<string, unknown>): RequirementRevision {
    return {
      id: String(row.id),
      docId: String(row.doc_id),
      version: Number(row.version),
      changeKind: String(row.change_kind) as RequirementRevision['changeKind'],
      changeReason: String(row.change_reason ?? ''),
      rawInputText: String(row.raw_input_text ?? ''),
      attachments: JSON.parse(String(row.attachments_json ?? '[]')) as RequirementSourceAttachment[],
      spec: JSON.parse(String(row.spec_json)) as StructuredRequirementSpec,
      cliToolId: String(row.cli_tool_id) as RequirementRevision['cliToolId'],
      cliToolLabel: String(row.cli_tool_label),
      createdAt: String(row.created_at),
    };
  }

  private mapRepository(row: Record<string, unknown>): Repository {
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      name: String(row.name),
      rootPath: String(row.root_path),
      gitCommonDir: String(row.git_common_dir),
      createdAt: String(row.created_at),
    };
  }

  private mapWorktree(row: Record<string, unknown>): Worktree {
    return {
      id: String(row.id),
      repositoryId: String(row.repository_id),
      path: String(row.path),
      branchName: row.branch_name ? String(row.branch_name) : null,
      lastHeadOid: row.last_head_oid ? String(row.last_head_oid) : null,
      isMain: Number(row.is_main) === 1,
    };
  }
}
