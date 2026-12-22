/**
 * 左侧极简图标主导航栏（Activity Rail）
 * 严格按 ADR-001 收敛为 3 主视图 + 1 设置页：
 * - 上方高频：蓝图总览 (1) / 聚焦审阅台 (2)
 * - 底部低频：区片编排器 (3) / 引擎与存储设置 (4)
 */
import React from 'react';
import {
  FileDiff,
  FileText,
  Layers,
  LayoutGrid,
  Settings,
} from 'lucide-react';
import { useReviewStore, type ActiveNavView } from '../store/useReviewStore';

interface NavButtonProps {
  view: ActiveNavView;
  label: string;
  shortcut: string;
  icon: React.ReactNode;
  badgeCount?: number;
  disabled?: boolean;
}

function NavButton({ view, label, shortcut, icon, badgeCount, disabled }: NavButtonProps) {
  const activeView = useReviewStore((s) => s.activeView);
  const setActiveView = useReviewStore((s) => s.setActiveView);
  const isActive = activeView === view;

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setActiveView(view)}
      title={`${label} (快捷键 ${shortcut})`}
      aria-label={label}
      aria-current={isActive ? 'page' : undefined}
      style={{
        backgroundColor: isActive ? 'var(--surface-elevated)' : 'transparent',
        color: isActive ? 'var(--text-primary)' : 'var(--text-muted)',
        borderColor: isActive ? 'var(--border-strong)' : 'transparent',
      }}
      className="relative flex h-11 w-11 flex-col items-center justify-center rounded-md border transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
    >
      {isActive && (
        <span
          style={{ backgroundColor: 'var(--accent-primary)' }}
          className="absolute -left-1.5 top-2 bottom-2 w-0.5 rounded-r"
        />
      )}
      {icon}
      <span className="mt-0.5 text-[10px] leading-none">{label.slice(0, 2)}</span>
      {typeof badgeCount === 'number' && badgeCount > 0 && (
        <span
          style={{
            backgroundColor: 'var(--status-danger)',
            color: 'var(--accent-primary-text)',
          }}
          className="tabular-nums absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold"
        >
          {badgeCount > 99 ? '99+' : badgeCount}
        </span>
      )}
    </button>
  );
}

export function ActivityRail() {
  const overview = useReviewStore((s) => s.overview);
  const hasSession = Boolean(overview);
  const alertCount =
    (overview?.stats.protectedTouchFiles ?? 0) +
    Object.values(overview?.stats.outOfScopeByDomain ?? {}).reduce((a, b) => a + b, 0);
  const reqPendingBadge = overview?.activeRequirement?.hasUnreviewedRequirementChange ? 1 : 0;

  return (
    <aside
      style={{
        backgroundColor: 'var(--surface-rail)',
        borderColor: 'var(--border-subtle)',
      }}
      className="flex w-15 shrink-0 flex-col items-center justify-between border-r py-3 select-none"
    >
      <div className="flex flex-col items-center gap-2">
        <NavButton
          view="blueprint"
          label="简报"
          shortcut="1"
          icon={<LayoutGrid size={17} />}
          badgeCount={alertCount}
          disabled={!hasSession}
        />
        <NavButton
          view="requirements"
          label="需求"
          shortcut="2"
          icon={<FileText size={17} />}
          badgeCount={reqPendingBadge}
          disabled={!hasSession}
        />
        <NavButton
          view="workbench"
          label="源码"
          shortcut="3"
          icon={<FileDiff size={17} />}
          disabled={!hasSession}
        />
      </div>

      <div className="flex flex-col items-center gap-2">
        <NavButton
          view="zones"
          label="区片编排"
          shortcut="4"
          icon={<Layers size={17} />}
          disabled={!hasSession}
        />
        <NavButton
          view="settings"
          label="设置"
          shortcut="5"
          icon={<Settings size={17} />}
        />
      </div>
    </aside>
  );
}
