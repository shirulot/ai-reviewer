/**
 * 通用语义徽章与域标签组件
 * 严格遵循无障碍规则：任何状态均以图标 + 语义文案 + 边框共同表达，不单靠颜色。
 */
import React from 'react';
import type { ZoneDomain } from '@core/domain/types';

export type BadgeTone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'fe' | 'contract' | 'be' | 'infra';

interface StatusBadgeProps {
  tone: BadgeTone;
  icon?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

const TONE_STYLE: Record<BadgeTone, React.CSSProperties> = {
  neutral: {
    color: 'var(--text-secondary)',
    backgroundColor: 'var(--surface-elevated)',
    borderColor: 'var(--border-default)',
  },
  ok: {
    color: 'var(--status-ok)',
    backgroundColor: 'var(--status-ok-bg)',
    borderColor: 'var(--status-ok-border)',
  },
  warn: {
    color: 'var(--status-warn)',
    backgroundColor: 'var(--status-warn-bg)',
    borderColor: 'var(--status-warn-border)',
  },
  danger: {
    color: 'var(--status-danger)',
    backgroundColor: 'var(--status-danger-bg)',
    borderColor: 'var(--status-danger-border)',
  },
  info: {
    color: 'var(--status-info)',
    backgroundColor: 'var(--status-info-bg)',
    borderColor: 'var(--status-info-border)',
  },
  fe: {
    color: 'var(--domain-fe)',
    backgroundColor: 'var(--domain-fe-bg)',
    borderColor: 'var(--domain-fe-border)',
  },
  contract: {
    color: 'var(--domain-contract)',
    backgroundColor: 'var(--domain-contract-bg)',
    borderColor: 'var(--domain-contract-border)',
  },
  be: {
    color: 'var(--domain-be)',
    backgroundColor: 'var(--domain-be-bg)',
    borderColor: 'var(--domain-be-border)',
  },
  infra: {
    color: 'var(--domain-infra)',
    backgroundColor: 'var(--domain-infra-bg)',
    borderColor: 'var(--domain-infra-border)',
  },
};

export function domainAccentToTone(accent?: ZoneDomain['accentToken']): BadgeTone {
  if (accent === 'fe' || accent === 'contract' || accent === 'be' || accent === 'infra') {
    return accent;
  }
  return 'neutral';
}

export function StatusBadge({ tone, icon, children, className = '' }: StatusBadgeProps) {
  return (
    <span
      style={TONE_STYLE[tone]}
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium leading-none whitespace-nowrap ${className}`}
    >
      {icon && <span className="inline-flex shrink-0 items-center">{icon}</span>}
      <span>{children}</span>
    </span>
  );
}
