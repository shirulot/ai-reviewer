/**
 * 交互式前后端三类证据影响图谱（Phase 2 · 基于 @xyflow/react）
 * - 按前后端大域自动分层布局（左 FE / 中 CONTRACT / 右 BE / 下 INFRA），避免节点杂乱重叠
 * - 边按三类证据与架构红线编码：违规红线（红虚线动画）/ 显式契约（金珀实线）/ 源码依赖（钢蓝实线）/ 推测路由（琥珀虚线低置信）
 * - 点击节点联动右侧小块检查器，点击边展示精确代码行证据卡
 */
import { useMemo, useState } from 'react';
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  type Edge,
  type Node,
} from '@xyflow/react';
import { AlertOctagon, ArrowUpRight, Filter, GitFork, Info, Lock } from 'lucide-react';
import type { ImpactEdge, ImpactEvidenceKind, ReviewOverviewPayload } from '@core/domain/types';
import { domainAccentToTone, StatusBadge } from '../../components/Badge';
import { useReviewStore } from '../../store/useReviewStore';

interface ImpactGraphCanvasProps {
  overview: ReviewOverviewPayload;
}

type EdgeFilter = 'all' | 'cross_domain' | 'violations_and_contracts';

const DOMAIN_X_COLUMN: Record<string, number> = {
  frontend: 40,
  contract: 370,
  backend: 680,
  infra: 370,
};

const EVIDENCE_LABELS: Record<ImpactEvidenceKind, string> = {
  source_dependency: '源码依赖',
  explicit_contract: '显式契约',
  inferred_link: '推测路由·需确认',
};

export function ImpactGraphCanvas({ overview }: ImpactGraphCanvasProps) {
  const selectBlockInBlueprint = useReviewStore((s) => s.selectBlockInBlueprint);
  const drillDownToBlockInWorkbench = useReviewStore((s) => s.drillDownToBlockInWorkbench);

  const [edgeFilter, setEdgeFilter] = useState<EdgeFilter>('all');
  const [selectedEdge, setSelectedEdge] = useState<ImpactEdge | null>(null);

  const domainMap = useMemo(
    () => new Map(overview.domains.map((d) => [d.id, d])),
    [overview.domains],
  );

  const filteredRawEdges = useMemo(() => {
    return overview.impactGraph.edges.filter((e) => {
      if (edgeFilter === 'cross_domain') return e.isCrossDomain;
      if (edgeFilter === 'violations_and_contracts') {
        return e.isBoundaryViolation || e.evidenceKind === 'explicit_contract';
      }
      return true;
    });
  }, [overview.impactGraph.edges, edgeFilter]);

  const { flowNodes, flowEdges } = useMemo(() => {
    // 按大域纵列排布节点坐标
    const rowCounter = new Map<string, number>();
    const nodes: Node[] = overview.impactGraph.nodes.map((n) => {
      const domId = n.domainId ?? 'infra';
      const idx = rowCounter.get(domId) ?? 0;
      rowCounter.set(domId, idx + 1);

      const x = DOMAIN_X_COLUMN[domId] ?? 680;
      const yBase = domId === 'infra' ? 420 : 40;
      const y = yBase + idx * 116;

      const dom = n.domainId ? domainMap.get(n.domainId) : undefined;
      const isDanger = n.isProtected || n.isOutOfScope;

      return {
        id: n.id,
        position: { x, y },
        draggable: true,
        style: {
          width: 245,
          padding: 0,
          background: 'transparent',
          border: 'none',
        },
        data: {
          label: (
            <div
              style={{
                backgroundColor: isDanger
                  ? 'var(--status-danger-bg)'
                  : n.isModified
                    ? 'var(--surface-elevated)'
                    : 'var(--surface-panel)',
                borderColor: isDanger
                  ? 'var(--status-danger-border)'
                  : n.ring === 0
                    ? 'var(--accent-primary)'
                    : 'var(--border-strong)',
                borderStyle: n.ring === 2 ? 'dashed' : 'solid',
              }}
              className="flex flex-col gap-1.5 rounded-md border p-2.5 text-left"
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  {dom && (
                    <StatusBadge tone={domainAccentToTone(dom.accentToken)}>
                      {dom.shortLabel}
                    </StatusBadge>
                  )}
                  <span
                    style={{ color: 'var(--text-primary)' }}
                    className="truncate text-xs font-semibold"
                  >
                    {n.label}
                  </span>
                </div>
                {n.isProtected && <Lock size={11} style={{ color: 'var(--status-danger)' }} />}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <StatusBadge tone={n.ring === 0 ? 'info' : n.ring === 1 ? 'warn' : 'neutral'}>
                  {n.ring === 0 ? 'Ring 0 直接改动' : n.ring === 1 ? 'Ring 1 直接波及' : 'Ring 2 间接传导'}
                </StatusBadge>
                {n.isOutOfScope && <StatusBadge tone="danger">越界</StatusBadge>}
                {n.changedFiles > 0 && (
                  <span style={{ color: 'var(--text-muted)' }} className="tabular-nums text-[10px]">
                    {n.changedFiles} 文件
                  </span>
                )}
              </div>
            </div>
          ),
        },
      };
    });

    const edges: Edge[] = filteredRawEdges.map((e) => {
      const stroke = e.isBoundaryViolation
        ? 'var(--status-danger)'
        : e.evidenceKind === 'explicit_contract'
          ? 'var(--domain-contract)'
          : e.evidenceKind === 'inferred_link'
            ? 'var(--status-warn)'
            : 'var(--domain-fe)';

      const dashed = e.isBoundaryViolation || e.evidenceKind === 'inferred_link';

      return {
        id: e.id,
        source: e.source,
        target: e.target,
        animated: e.isBoundaryViolation,
        label: e.isBoundaryViolation ? '违规依赖红线' : EVIDENCE_LABELS[e.evidenceKind],
        labelStyle: {
          fill: stroke,
          fontSize: 10,
          fontWeight: 600,
        },
        labelBgStyle: {
          fill: 'var(--surface-panel)',
          fillOpacity: 0.92,
        },
        style: {
          stroke,
          strokeWidth: e.isBoundaryViolation ? 2.4 : 1.6,
          strokeDasharray: dashed ? '6 4' : undefined,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
        },
        data: { rawEdge: e },
      };
    });

    return { flowNodes: nodes, flowEdges: edges };
  }, [overview.impactGraph.nodes, filteredRawEdges, domainMap]);

  if (overview.impactGraph.nodes.length === 0) {
    return (
      <div
        style={{ color: 'var(--text-muted)' }}
        className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs"
      >
        <GitFork size={24} />
        <div>当前对比视角下暂未检测到可构建的跨小块影响节点</div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 图谱筛选与图例工具栏 */}
      <div
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-subtle)',
        }}
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs"
      >
        <div className="flex items-center gap-1.5">
          <Filter size={12} style={{ color: 'var(--text-muted)' }} />
          {(
            [
              { id: 'all', label: `全部边 (${overview.impactGraph.edges.length})` },
              { id: 'cross_domain', label: `仅跨前后端 (${overview.impactGraph.stats.crossDomainEdgeCount})` },
              {
                id: 'violations_and_contracts',
                label: `违规与契约 (${overview.impactGraph.stats.violationEdgeCount + overview.impactGraph.contractChanges.length})`,
              },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setEdgeFilter(item.id)}
              style={{
                backgroundColor:
                  edgeFilter === item.id ? 'var(--accent-primary)' : 'var(--surface-inset)',
                borderColor:
                  edgeFilter === item.id ? 'var(--accent-primary)' : 'var(--border-default)',
                color:
                  edgeFilter === item.id ? 'var(--accent-primary-text)' : 'var(--text-secondary)',
              }}
              className="rounded border px-2 py-0.5 text-[11px] font-medium"
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          <span className="inline-flex items-center gap-1" style={{ color: 'var(--status-danger)' }}>
            <AlertOctagon size={11} /> 红色虚线：架构违规红线
          </span>
          <span className="inline-flex items-center gap-1" style={{ color: 'var(--domain-contract)' }}>
            ● 金珀实线：显式契约
          </span>
          <span className="inline-flex items-center gap-1" style={{ color: 'var(--domain-fe)' }}>
            ● 钢蓝实线：AST 源码依赖
          </span>
          <span className="inline-flex items-center gap-1" style={{ color: 'var(--status-warn)' }}>
            ┄ 琥珀虚线：推测路由(低置信)
          </span>
        </div>
      </div>

      {/* React Flow 画布 */}
      <div className="relative min-h-0 flex-1">
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          onNodeClick={(_e, node) => {
            const raw = overview.impactGraph.nodes.find((n) => n.id === node.id);
            if (raw?.blockId) {
              selectBlockInBlueprint(raw.blockId);
            }
          }}
          onEdgeClick={(_e, edge) => {
            const rawEdge = (edge.data as { rawEdge?: ImpactEdge } | undefined)?.rawEdge ?? null;
            setSelectedEdge(rawEdge);
          }}
          proOptions={{ hideAttribution: true }}
        >
          <Background color="var(--border-subtle)" gap={20} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>

        {/* 底部选中边证据浮窗 */}
        {selectedEdge && (
          <div
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: selectedEdge.isBoundaryViolation
                ? 'var(--status-danger-border)'
                : 'var(--border-strong)',
            }}
            className="absolute right-4 bottom-4 left-14 z-10 flex items-center justify-between gap-4 rounded-md border px-3.5 py-2.5 text-xs shadow-xl"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <StatusBadge
                  tone={
                    selectedEdge.isBoundaryViolation
                      ? 'danger'
                      : selectedEdge.evidenceKind === 'explicit_contract'
                        ? 'contract'
                        : selectedEdge.evidenceKind === 'inferred_link'
                          ? 'warn'
                          : 'fe'
                  }
                  icon={<Info size={10} />}
                >
                  {selectedEdge.isBoundaryViolation
                    ? '架构依赖违规'
                    : EVIDENCE_LABELS[selectedEdge.evidenceKind]}{' '}
                  · 置信度:{selectedEdge.confidence}
                </StatusBadge>
                <span style={{ color: 'var(--text-primary)' }} className="truncate font-medium">
                  {selectedEdge.evidenceText}
                </span>
              </div>
              {selectedEdge.violationReason && (
                <div style={{ color: 'var(--status-danger)' }} className="mt-1 text-[11px]">
                  红线原因：{selectedEdge.violationReason}
                </div>
              )}
            </div>

            {selectedEdge.sourceFile && (
              <button
                type="button"
                onClick={() =>
                  drillDownToBlockInWorkbench(
                    null,
                    selectedEdge.sourceFile,
                    selectedEdge.sourceLine ?? null,
                  )
                }
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary-text)',
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium hover:opacity-90"
              >
                <span>定位源码</span>
                <ArrowUpRight size={12} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
