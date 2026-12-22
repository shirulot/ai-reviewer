/**
 * 极简模块卡片（BlockCard）
 * 仅展示 3 项高信号信息 + 抽查分级与安全整块放行：
 * 1. 模块名称 + 最高优先级状态标签（核心禁区 / 范围越界 / 依赖违规 / 优先精读 / 低风险资源 / 已审毕）
 * 2. 变动规模与快捷整块认可（仅对无高危告警模块开放，解决 6 个背景 XML 逐个点认可的摩擦）
 * 3. 前 3 个改动文件快捷预览（单击文件名直达高亮 Diff）
 */
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  FileCode2,
  Lock,
  ShieldAlert,
} from 'lucide-react';
import type { BlockState, FileDiffMeta, ZoneDomain } from '@core/domain/types';
import { StatusBadge } from '../../components/Badge';

interface BlockCardProps {
  block: BlockState;
  domain?: ZoneDomain;
  files: FileDiffMeta[];
  onOpenBlock: () => void;
  onOpenFile: (filePath: string) => void;
  onQuickApproveBlock?: () => void;
}

export function BlockCard({
  block,
  domain,
  files,
  onOpenBlock,
  onOpenFile,
  onQuickApproveBlock,
}: BlockCardProps) {
  const isUntouched = block.change === 'unchanged';
  const hasProtectedViolation = block.violations.protectedTouchCount > 0;
  const hasScopeViolation = block.violations.scopeViolationCount > 0;
  const hasDepViolation = block.violations.dependencyViolationCount > 0;
  const hasDanger = hasProtectedViolation || hasScopeViolation || hasDepViolation;

  const mustReviewCount = files.filter((f) => f.triageTier === 'must_review').length;
  const allLowRiskAssets =
    files.length > 0 && files.every((f) => f.triageTier === 'low_risk_asset');

  let borderColor = 'var(--border-subtle)';
  let backgroundColor = 'var(--surface-panel)';
  if (hasDanger) {
    borderColor = 'var(--status-danger-border)';
    backgroundColor = 'var(--status-danger-bg)';
  } else if (block.impacted && isUntouched) {
    borderColor = 'var(--status-warn-border)';
    backgroundColor = 'var(--status-warn-bg)';
  } else if (!isUntouched) {
    borderColor = 'var(--border-default)';
    backgroundColor = 'var(--surface-elevated)';
  }

  // 每张卡片最多显示 1 个主状态徽标，清晰表达抽查优先级
  const primaryBadge = (() => {
    if (hasProtectedViolation) {
      return (
        <StatusBadge tone="danger" icon={<Lock size={10} />}>
          核心禁区
        </StatusBadge>
      );
    }
    if (hasScopeViolation) {
      return (
        <StatusBadge tone="danger" icon={<AlertTriangle size={10} />}>
          范围越界
        </StatusBadge>
      );
    }
    if (hasDepViolation) {
      return (
        <StatusBadge tone="danger" icon={<ShieldAlert size={10} />}>
          依赖违规
        </StatusBadge>
      );
    }
    if (block.reworkFileCount > 0) {
      return <StatusBadge tone="danger">待返工 {block.reworkFileCount}</StatusBadge>;
    }
    if (block.riskCount > 0) {
      return <StatusBadge tone="warn">关注 {block.riskCount}</StatusBadge>;
    }
    if (block.impacted && isUntouched) {
      return <StatusBadge tone="warn">受影响</StatusBadge>;
    }
    if (!isUntouched && block.unreviewedFileCount === 0) {
      return (
        <StatusBadge tone="ok" icon={<CheckCircle2 size={10} />}>
          已审毕
        </StatusBadge>
      );
    }
    if (!isUntouched && allLowRiskAssets) {
      return <StatusBadge tone="neutral">低风险资源</StatusBadge>;
    }
    if (!isUntouched && mustReviewCount > 0) {
      return <StatusBadge tone="info">优先精读 {mustReviewCount}</StatusBadge>;
    }
    if (!isUntouched) {
      return <StatusBadge tone="neutral">建议抽查</StatusBadge>;
    }
    return null;
  })();

  const previewFiles = files.slice(0, 3);
  const extraCount = Math.max(0, files.length - previewFiles.length);
  const canQuickApprove =
    Boolean(onQuickApproveBlock) &&
    !isUntouched &&
    !hasDanger &&
    block.riskCount === 0 &&
    block.unreviewedFileCount > 0;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpenBlock}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpenBlock();
        }
      }}
      style={{
        borderColor,
        backgroundColor,
        opacity: isUntouched && !block.impacted ? 0.52 : 1,
      }}
      className="group flex cursor-pointer flex-col gap-2.5 rounded-lg border p-3.5 text-left transition-colors hover:border-[var(--border-strong)] hover:opacity-100"
    >
      {/* 标题与主状态 */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              style={{ color: 'var(--text-primary)' }}
              className="truncate text-[13px] font-semibold"
            >
              {block.blockName}
            </span>
          </div>
          {domain && (
            <div style={{ color: 'var(--text-muted)' }} className="mt-0.5 text-[11px]">
              {domain.name}
            </div>
          )}
        </div>
        {primaryBadge}
      </div>

      {/* 改动度量 + 整块快速认可按钮 */}
      {isUntouched ? (
        <div style={{ color: 'var(--text-muted)' }} className="text-[11px]">
          {block.impacted ? '本身未改，但被本次改动引用波及' : '本次无改动'}
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 text-xs">
            <span style={{ color: 'var(--text-secondary)' }} className="tabular-nums">
              {block.changedFiles} 个改动文件
              {block.unreviewedFileCount > 0 && (
                <span style={{ color: 'var(--text-muted)' }}> · 待审 {block.unreviewedFileCount}</span>
              )}
            </span>
            <span className="font-mono-code flex items-center gap-1.5 text-[11px]">
              <span style={{ color: 'var(--diff-add-text)' }}>+{block.additions}</span>
              <span style={{ color: 'var(--diff-del-text)' }}>-{block.deletions}</span>
            </span>
          </div>

          {/* 改动文件速览：点文件名直达对应 Diff */}
          {previewFiles.length > 0 && (
            <div
              style={{ borderColor: 'var(--border-subtle)' }}
              className="flex flex-col gap-1 border-t pt-2"
            >
              {previewFiles.map((file) => {
                const fileName = file.path.split('/').pop() ?? file.path;
                return (
                  <button
                    key={file.fileKey}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenFile(file.path);
                    }}
                    style={{ color: 'var(--text-secondary)' }}
                    className="flex items-center justify-between gap-2 rounded px-1.5 py-0.5 text-left text-[11px] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    title={`${file.path}${file.triageReason ? ` · ${file.triageReason}` : ''}`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <FileCode2
                        size={11}
                        style={{
                          color:
                            file.triageTier === 'must_review'
                              ? 'var(--domain-fe)'
                              : 'var(--text-muted)',
                        }}
                        className="shrink-0"
                      />
                      <span className="font-mono-code truncate">{fileName}</span>
                    </span>
                    <span className="font-mono-code shrink-0 text-[10px]">
                      <span style={{ color: 'var(--diff-add-text)' }}>+{file.additions}</span>{' '}
                      <span style={{ color: 'var(--diff-del-text)' }}>-{file.deletions}</span>
                    </span>
                  </button>
                );
              })}

              {(extraCount > 0 || canQuickApprove) && (
                <div className="flex items-center justify-between gap-2 px-1.5 pt-1 text-[10px]">
                  <span style={{ color: 'var(--text-muted)' }}>
                    {extraCount > 0 ? `还有 ${extraCount} 个文件` : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    {canQuickApprove && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onQuickApproveBlock?.();
                        }}
                        style={{
                          backgroundColor: 'var(--status-ok-bg)',
                          borderColor: 'var(--status-ok-border)',
                          color: 'var(--status-ok)',
                        }}
                        className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium hover:opacity-90"
                        title="确认该模块无需逐个精读后，一键标记此模块下全部文件为已认可"
                      >
                        <Check size={10} />
                        <span>整块认可</span>
                      </button>
                    )}
                    <span
                      style={{ color: 'var(--text-muted)' }}
                      className="inline-flex items-center gap-0.5 group-hover:text-[var(--domain-fe)]"
                    >
                      看代码 <ArrowRight size={10} />
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
