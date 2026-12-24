/**
 * 决策简报大块容器与分块导航栏（BriefingSectionFrame / BriefingSectionNav）
 * 将原本上下粘连的超长瀑布流拆分为 5 个视觉边界清晰的独立审查区块，
 * 支持「单块聚焦（默认）」与「全部展开（留足块间呼吸感）」双模式自由切换。
 */
import type { ReactNode } from 'react';
import { ArrowRight, Layers, LayoutList } from 'lucide-react';

export type BriefingSectionId =
  | 'behavior'
  | 'scope'
  | 'decisions'
  | 'findings'
  | 'seams_scenarios';

export type BriefingViewMode = 'tabbed' | 'all';

export interface BriefingNavItem {
  id: BriefingSectionId;
  step: string;
  label: string;
  countText: string;
  tone: 'neutral' | 'ok' | 'warn' | 'danger' | 'info';
  icon: ReactNode;
}

function badgeColors(tone: BriefingNavItem['tone']): {
  bg: string;
  border: string;
  text: string;
} {
  switch (tone) {
    case 'danger':
      return {
        bg: 'var(--status-danger-bg)',
        border: 'var(--status-danger-border)',
        text: 'var(--status-danger)',
      };
    case 'warn':
      return {
        bg: 'var(--status-warn-bg)',
        border: 'var(--status-warn-border)',
        text: 'var(--status-warn)',
      };
    case 'ok':
      return {
        bg: 'var(--status-ok-bg)',
        border: 'var(--status-ok-border)',
        text: 'var(--status-ok)',
      };
    case 'info':
      return {
        bg: 'var(--domain-fe-bg)',
        border: 'var(--domain-fe-border)',
        text: 'var(--domain-fe)',
      };
    default:
      return {
        bg: 'var(--surface-inset)',
        border: 'var(--border-default)',
        text: 'var(--text-muted)',
      };
  }
}

interface BriefingSectionNavProps {
  items: BriefingNavItem[];
  activeId: BriefingSectionId;
  viewMode: BriefingViewMode;
  onSelect: (id: BriefingSectionId) => void;
  onToggleViewMode: () => void;
}

/** 吸顶分块导航栏：5 大审查区块一键切换 + 全部展开切换 */
export function BriefingSectionNav({
  items,
  activeId,
  viewMode,
  onSelect,
  onToggleViewMode,
}: BriefingSectionNavProps) {
  return (
    <nav
      aria-label="审查简报分块导航"
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-default)',
      }}
      className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl border p-2 shadow-lg"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {items.map((item) => {
          const isActive = viewMode === 'tabbed' && activeId === item.id;
          const colors = badgeColors(item.tone);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              style={{
                backgroundColor: isActive ? 'var(--surface-elevated)' : 'transparent',
                borderColor: isActive ? 'var(--accent-primary)' : 'var(--border-subtle)',
                color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <span
                style={{
                  color: isActive ? 'var(--accent-primary)' : 'var(--text-muted)',
                }}
                className="font-mono-code text-[10px] font-semibold"
              >
                {item.step}
              </span>
              <span className="inline-flex items-center">{item.icon}</span>
              <span>{item.label}</span>
              <span
                style={{
                  backgroundColor: colors.bg,
                  borderColor: colors.border,
                  color: colors.text,
                }}
                className="tabular-nums rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-none"
              >
                {item.countText}
              </span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={onToggleViewMode}
        style={{
          backgroundColor:
            viewMode === 'all' ? 'var(--domain-fe-bg)' : 'var(--surface-elevated)',
          borderColor:
            viewMode === 'all' ? 'var(--domain-fe-border)' : 'var(--border-default)',
          color: viewMode === 'all' ? 'var(--domain-fe)' : 'var(--text-secondary)',
        }}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium hover:text-[var(--text-primary)]"
        title={
          viewMode === 'tabbed'
            ? '切换为一次展开全部分块（带独立块边框与间距）'
            : '切换为一次专注审一个分块'
        }
      >
        {viewMode === 'tabbed' ? <LayoutList size={12} /> : <Layers size={12} />}
        <span>{viewMode === 'tabbed' ? '全部展开' : '分块聚焦'}</span>
      </button>
    </nav>
  );
}

interface BriefingSectionFrameProps {
  id: string;
  step: string;
  title: string;
  subtitle: string;
  icon: ReactNode;
  accent?: 'default' | 'warn' | 'danger' | 'ok';
  headerRight?: ReactNode;
  nextSection?: { label: string; onClick: () => void };
  children: ReactNode;
}

/** 独立大区面板外壳：清晰头部栏 + 充足留白内容区 + 步进下一块按钮 */
export function BriefingSectionFrame({
  id,
  step,
  title,
  subtitle,
  icon,
  accent = 'default',
  headerRight,
  nextSection,
  children,
}: BriefingSectionFrameProps) {
  const borderColor =
    accent === 'danger'
      ? 'var(--status-danger-border)'
      : accent === 'warn'
        ? 'var(--status-warn-border)'
        : accent === 'ok'
          ? 'var(--status-ok-border)'
          : 'var(--border-default)';

  return (
    <section
      id={`briefing-section-${id}`}
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor,
      }}
      className="flex flex-col overflow-hidden rounded-xl border shadow-sm"
    >
      {/* 区块独立头部栏 */}
      <div
        style={{
          backgroundColor: 'var(--surface-elevated)',
          borderColor: 'var(--border-subtle)',
        }}
        className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            style={{
              backgroundColor: 'var(--surface-inset)',
              borderColor: 'var(--border-default)',
              color: 'var(--accent-primary)',
            }}
            className="font-mono-code inline-flex h-6 min-w-6 items-center justify-center rounded-md border px-1.5 text-[11px] font-semibold"
          >
            {step}
          </span>
          <div className="min-w-0">
            <h3
              style={{ color: 'var(--text-primary)' }}
              className="flex items-center gap-1.5 text-xs font-semibold"
            >
              {icon}
              <span>{title}</span>
            </h3>
            <p style={{ color: 'var(--text-muted)' }} className="mt-0.5 text-[11px]">
              {subtitle}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {headerRight}
          {nextSection && (
            <button
              type="button"
              onClick={nextSection.onClick}
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
            >
              <span>下一块：{nextSection.label}</span>
              <ArrowRight size={11} />
            </button>
          )}
        </div>
      </div>

      {/* 区块内容区 */}
      <div className="p-4">{children}</div>
    </section>
  );
}
