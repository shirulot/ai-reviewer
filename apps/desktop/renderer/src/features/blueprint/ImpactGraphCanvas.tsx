/**
 * 交互式影响图谱画布（Phase 2 · 基于 @xyflow/react）
 * - 跨角色智能布局：
 *   1. 全栈仓（含多个大域）：按 frontend(40) | contract(380) | backend(720) 排布，infra 居中偏下；
 *   2. 单端客户端 / 单端服务端：若存在多 Ring 则按 Ring 0→1→2 从左到右展示扩散链，若同处 Ring 0 则按大域分列；
 *   3. 任意列节点数超过 4 个时自动拆双子列横向展开并右移后续列，避免长竖条与重叠。
 * - 节点卡片聚合核心改动文件名（最多 2 个 + 剩余计数），单击联动检查器，双击直接下钻源码审阅。
 * - 边按三类证据与架构红线编码，零边场景展示轻量覆盖说明横幅，全量使用 tokens.css 语义变量。
 */
import { useMemo, useState } from 'react';
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
} from '@xyflow/react';
import {
  AlertOctagon,
  ArrowUpRight,
  FileCode2,
  Filter,
  GitFork,
  Info,
  Lock,
} from 'lucide-react';
import type {
  FileDiffMeta,
  ImpactEdge,
  ImpactEvidenceKind,
  ImpactNode,
  ProjectRole,
  ReviewOverviewPayload,
  ZoneDomain,
} from '@core/domain/types';
import { domainAccentToTone, StatusBadge } from '../../components/Badge';
import { useReviewStore } from '../../store/useReviewStore';

interface ImpactGraphCanvasProps {
  overview: ReviewOverviewPayload;
}

type EdgeFilter = 'all' | 'cross_domain' | 'violations_and_contracts';

interface NodePosition {
  x: number;
  y: number;
}

interface ColumnGroup {
  baseColIndex: number;
  nodes: ImpactNode[];
}

const NODE_WIDTH = 268;
/** 预估单张卡片最大高度（2 个代表文件预览 + 徽章），用于计算绝对不穿卡片的水平走廊 */
const EST_NODE_HEIGHT = 136;
/** 行步距 212：相邻两行卡片之间保留 76px 完整水平走廊供跨列边穿行 */
const NODE_ROW_STEP_Y = 212;
/** 默认大域列间距：268 + 148 = 416，留足竖向走廊给多条折线错开排布 */
const DOMAIN_COLUMN_GAP = 148;
/** Ring / 拓扑扩散列间距：268 + 148 = 416 */
const RING_COLUMN_GAP = 148;
const SUB_COLUMN_GAP = 32;
const MAX_ROWS_PER_SINGLE_COLUMN = 4;
const CANVAS_START_X = 48;
/** 顶部留出 72px 空间，确保第 0 行上方的顶部走廊完整可见 */
const CANVAS_START_Y = 72;
const FULLSTACK_INFRA_GAP_Y = 64;
const MAX_PREVIEW_FILES = 2;

interface CorridorRouteMeta {
  /** 相邻列直连时使用 adjacent；跨列或回指时使用 corridor 沿行间/顶部走廊绕行 */
  mode: 'adjacent' | 'corridor';
  /** 相邻列时为竖向折点 X；跨列时为源节点右侧出口 X */
  exitX: number;
  /** 跨列时为目标节点左侧入口 X */
  entryX?: number;
  /** 跨列时为位于卡片间隙中的安全水平走廊 Y */
  corridorY?: number;
}

interface CorridorEdgeData extends Record<string, unknown> {
  rawEdge: ImpactEdge;
  route?: CorridorRouteMeta;
  labelText?: string;
  labelColor?: string;
}

/** 将一组正交折线拐点转为带圆角的平滑 SVG Path（自动去重共线点、防止圆角过冲） */
function buildRoundedOrthogonalPath(
  rawPoints: Array<{ x: number; y: number }>,
  radius = 10,
): string {
  const pts: Array<{ x: number; y: number }> = [];
  for (const p of rawPoints) {
    const prev = pts[pts.length - 1];
    if (prev && Math.abs(prev.x - p.x) < 0.5 && Math.abs(prev.y - p.y) < 0.5) {
      continue;
    }
    pts.push(p);
  }
  const clean: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < pts.length; i++) {
    const curr = pts[i];
    if (clean.length >= 2) {
      const a = clean[clean.length - 2];
      const b = clean[clean.length - 1];
      const sameX = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - curr.x) < 0.5;
      const sameY = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - curr.y) < 0.5;
      if (sameX || sameY) {
        clean[clean.length - 1] = curr;
        continue;
      }
    }
    clean.push(curr);
  }

  if (clean.length === 0) return '';
  if (clean.length === 1) return `M ${clean[0].x} ${clean[0].y}`;
  if (clean.length === 2) return `M ${clean[0].x} ${clean[0].y} L ${clean[1].x} ${clean[1].y}`;

  let d = `M ${clean[0].x} ${clean[0].y}`;
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1];
    const curr = clean[i];
    const next = clean[i + 1];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);
    const r = Math.min(radius, len1 / 2, len2 / 2);

    const beforeX = curr.x - (dx1 / len1) * r;
    const beforeY = curr.y - (dy1 / len1) * r;
    const afterX = curr.x + (dx2 / len2) * r;
    const afterY = curr.y + (dy2 / len2) * r;
    d += ` L ${beforeX} ${beforeY} Q ${curr.x} ${curr.y} ${afterX} ${afterY}`;
  }
  const last = clean[clean.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

/**
 * 避障走廊正交边组件：
 * - 所有跨列边严格沿卡片行间/顶部空白走廊走线，数学上杜绝任何连线贯穿卡片内容；
 * - 拐角使用平滑圆角（10px），视觉整洁克制。
 */
function CorridorEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  style,
  markerEnd,
  data,
}: EdgeProps<Edge<CorridorEdgeData>>) {
  const route = data?.route;
  let points: Array<{ x: number; y: number }>;
  let labelX = (sourceX + targetX) / 2;
  let labelY = (sourceY + targetY) / 2;

  if (route?.mode === 'corridor' && route.corridorY !== undefined && route.entryX !== undefined) {
    points = [
      { x: sourceX, y: sourceY },
      { x: route.exitX, y: sourceY },
      { x: route.exitX, y: route.corridorY },
      { x: route.entryX, y: route.corridorY },
      { x: route.entryX, y: targetY },
      { x: targetX, y: targetY },
    ];
    labelX = (route.exitX + route.entryX) / 2;
    labelY = route.corridorY;
  } else {
    const midX = route?.exitX ?? (sourceX + targetX) / 2;
    points = [
      { x: sourceX, y: sourceY },
      { x: midX, y: sourceY },
      { x: midX, y: targetY },
      { x: targetX, y: targetY },
    ];
    labelX = midX;
    labelY = (sourceY + targetY) / 2;
  }

  const edgePath = buildRoundedOrthogonalPath(points, 10);

  return (
    <>
      <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />
      {data?.labelText && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'none',
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-default)',
              color: data.labelColor ?? 'var(--text-secondary)',
            }}
            className="rounded border px-1.5 py-0.5 text-[10px] font-semibold shadow-sm"
          >
            {data.labelText}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const IMPACT_EDGE_TYPES = {
  corridor: CorridorEdge,
};

const EVIDENCE_LABELS: Record<ImpactEvidenceKind, string> = {
  source_dependency: '源码依赖',
  explicit_contract: '显式契约',
  inferred_link: '推测路由·需确认',
};

/** 从相对路径提取展示用文件名 */
function getFileBaseName(filePath: string): string {
  return filePath.split('/').pop() ?? filePath;
}

/** 计算改动文件作为节点代表文件的展示优先级（高危/核心逻辑优先于低风险资源） */
function getCoreFilePriority(file: FileDiffMeta): number {
  let score = 0;
  if (file.isProtectedTouch || file.isOutOfScope) score += 1000;
  if (file.signalCount > 0) score += 200;
  if (file.triageTier === 'must_review') score += 300;
  else if (file.triageTier === 'sample') score += 150;
  return score;
}

/** 按 blockId（未归类走 __unmapped__）聚合各模块改动文件，并按核心程度排序 */
function groupCoreFilesByNodeKey(filesMeta: FileDiffMeta[]): Map<string, FileDiffMeta[]> {
  const grouped = new Map<string, FileDiffMeta[]>();
  for (const file of filesMeta) {
    const key = file.blockId ?? (file.isUnmapped ? '__unmapped__' : null);
    if (!key) continue;
    const list = grouped.get(key);
    if (list) list.push(file);
    else grouped.set(key, [file]);
  }

  for (const list of grouped.values()) {
    list.sort((a, b) => {
      const priorityDiff = getCoreFilePriority(b) - getCoreFilePriority(a);
      if (priorityDiff !== 0) return priorityDiff;
      const linesDiff = b.additions + b.deletions - (a.additions + a.deletions);
      if (linesDiff !== 0) return linesDiff;
      return a.path.localeCompare(b.path);
    });
  }

  return grouped;
}

/** 同列节点按风险与变动规模排序，确保关键模块靠上展示 */
function sortNodesInColumn(nodes: ImpactNode[]): ImpactNode[] {
  return [...nodes].sort((a, b) => {
    const dangerA = a.isProtected || a.isOutOfScope ? 1 : 0;
    const dangerB = b.isProtected || b.isOutOfScope ? 1 : 0;
    if (dangerA !== dangerB) return dangerB - dangerA;
    if (a.ring !== b.ring) return a.ring - b.ring;
    if (a.changedFiles !== b.changedFiles) return b.changedFiles - a.changedFiles;
    if (a.riskCount !== b.riskCount) return b.riskCount - a.riskCount;
    return a.label.localeCompare(b.label);
  });
}

/**
 * 排布一组有序纵列：
 * - 单列超过 4 个节点自动拆成双子列横向展开；
 * - 后续列自动右移避让双子列占用的水平空间，杜绝节点重叠。
 */
function layoutColumnGroups(
  groups: ColumnGroup[],
  columnGap: number,
  startY: number,
  positions: Map<string, NodePosition>,
): { hasNodes: boolean; minX: number; maxRight: number; maxBottomY: number } {
  let minNextX = CANVAS_START_X;
  let hasNodes = false;
  let minX = Number.POSITIVE_INFINITY;
  let maxRight = Number.NEGATIVE_INFINITY;
  let maxBottomY = startY;

  for (const group of groups) {
    if (group.nodes.length === 0) continue;
    const sorted = sortNodesInColumn(group.nodes);
    const baseX = CANVAS_START_X + group.baseColIndex * (NODE_WIDTH + columnGap);
    const colStartX = Math.max(baseX, minNextX);
    const subCols = sorted.length > MAX_ROWS_PER_SINGLE_COLUMN ? 2 : 1;
    const colWidth = subCols === 2 ? NODE_WIDTH * 2 + SUB_COLUMN_GAP : NODE_WIDTH;

    sorted.forEach((node, idx) => {
      const subCol = idx % subCols;
      const row = Math.floor(idx / subCols);
      const x = colStartX + subCol * (NODE_WIDTH + SUB_COLUMN_GAP);
      const y = startY + row * NODE_ROW_STEP_Y;
      positions.set(node.id, { x, y });
    });

    const rowCount = Math.ceil(sorted.length / subCols);
    const colBottomY = startY + rowCount * NODE_ROW_STEP_Y;

    hasNodes = true;
    minX = Math.min(minX, colStartX);
    maxRight = Math.max(maxRight, colStartX + colWidth);
    maxBottomY = Math.max(maxBottomY, colBottomY);
    minNextX = colStartX + colWidth + columnGap;
  }

  return { hasNodes, minX, maxRight, maxBottomY };
}

/** 单端项目同 Ring 场景下，将大域 ID 映射到三列槽位（0: 40, 1: 380, 2: 720） */
function resolveSingleRoleDomainCol(
  domainId: string | null,
  domainMap: Map<string, ZoneDomain>,
): 0 | 1 | 2 {
  if (domainId === 'client-ui' || domainId === 'server-api' || domainId === 'frontend') {
    return 0;
  }
  if (domainId === 'client-logic' || domainId === 'server-core' || domainId === 'contract') {
    return 1;
  }
  if (domainId === 'infra' || domainId === 'backend' || !domainId) {
    return 2;
  }
  const order = domainMap.get(domainId)?.order;
  if (order === 0) return 0;
  if (order === 1) return 1;
  return 2;
}

/**
 * 基于真实依赖边方向的左→右 DAG 拓扑分层布局：
 * - 被依赖的基础/源头模块放最左（Layer 0），依次向右流动到中间层、顶层消费与测试模块；
 * - 同层内按关联的左侧节点平均 Y 坐标（重心法）排序，大幅减少交叉；
 * - 无连线的孤立模块整齐排在最右侧列，不干扰主依赖流。
 */
function computeDagLayeredPositions(
  nodes: ImpactNode[],
  edges: ImpactEdge[],
): Map<string, NodePosition> {
  const positions = new Map<string, NodePosition>();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();

  for (const n of nodes) {
    inDegree.set(n.id, 0);
    outgoing.set(n.id, []);
    incoming.set(n.id, []);
  }

  const seenPair = new Set<string>();
  for (const e of edges) {
    if (e.source === e.target) continue;
    if (!nodeMap.has(e.source) || !nodeMap.has(e.target)) continue;
    const key = `${e.source}->${e.target}`;
    if (seenPair.has(key)) continue;
    seenPair.add(key);
    outgoing.get(e.source)!.push(e.target);
    incoming.get(e.target)!.push(e.source);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }

  const connectedNodes = nodes.filter(
    (n) => (outgoing.get(n.id)?.length ?? 0) > 0 || (incoming.get(n.id)?.length ?? 0) > 0,
  );
  const isolatedNodes = nodes.filter(
    (n) => (outgoing.get(n.id)?.length ?? 0) === 0 && (incoming.get(n.id)?.length ?? 0) === 0,
  );

  // Kahn 拓扑层级计算（遇环时按剩余最小入度打破，绝不死循环）
  const layerOf = new Map<string, number>();
  const remIn = new Map<string, number>();
  for (const n of connectedNodes) {
    remIn.set(n.id, inDegree.get(n.id) ?? 0);
  }

  const queue: string[] = [];
  for (const n of sortNodesInColumn(connectedNodes)) {
    if ((remIn.get(n.id) ?? 0) === 0) {
      layerOf.set(n.id, 0);
      queue.push(n.id);
    }
  }

  const processed = new Set<string>();
  while (processed.size < connectedNodes.length) {
    if (queue.length === 0) {
      // 有循环依赖时选当前未处理中入度最小者破环
      const next = sortNodesInColumn(connectedNodes.filter((n) => !processed.has(n.id))).sort(
        (a, b) => (remIn.get(a.id) ?? 0) - (remIn.get(b.id) ?? 0),
      )[0];
      if (!next) break;
      if (!layerOf.has(next.id)) layerOf.set(next.id, 0);
      queue.push(next.id);
    }

    const cur = queue.shift()!;
    if (processed.has(cur)) continue;
    processed.add(cur);
    const curLayer = layerOf.get(cur) ?? 0;

    for (const nxt of outgoing.get(cur) ?? []) {
      if (processed.has(nxt)) continue;
      const nextLayer = Math.max(layerOf.get(nxt) ?? 0, curLayer + 1);
      layerOf.set(nxt, Math.min(nextLayer, 4));
      const nextIn = (remIn.get(nxt) ?? 1) - 1;
      remIn.set(nxt, nextIn);
      if (nextIn <= 0) {
        queue.push(nxt);
      }
    }
  }

  // 按层聚合，并逐层用重心法排序减少连线交叉
  const maxLayer = Array.from(layerOf.values()).reduce((a, b) => Math.max(a, b), 0);
  const layers: ImpactNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const n of connectedNodes) {
    layers[layerOf.get(n.id) ?? 0].push(n);
  }

  const rowIndexMap = new Map<string, number>();
  const colStepX = NODE_WIDTH + RING_COLUMN_GAP;

  layers.forEach((layerNodes, layerIdx) => {
    const ordered =
      layerIdx === 0
        ? sortNodesInColumn(layerNodes)
        : [...layerNodes].sort((a, b) => {
            const avgRow = (id: string) => {
              const preds = (incoming.get(id) ?? []).filter((p) => rowIndexMap.has(p));
              if (preds.length === 0) return 999;
              return preds.reduce((sum, p) => sum + (rowIndexMap.get(p) ?? 0), 0) / preds.length;
            };
            const diff = avgRow(a.id) - avgRow(b.id);
            if (Math.abs(diff) > 0.01) return diff;
            return a.label.localeCompare(b.label);
          });

    // 居中垂直对齐每列，让整体流向更均衡美观
    ordered.forEach((node, rowIdx) => {
      rowIndexMap.set(node.id, rowIdx);
      positions.set(node.id, {
        x: CANVAS_START_X + layerIdx * colStepX,
        y: CANVAS_START_Y + rowIdx * NODE_ROW_STEP_Y,
      });
    });
  });

  if (isolatedNodes.length > 0) {
    const isoColIdx = connectedNodes.length > 0 ? maxLayer + 1 : 0;
    sortNodesInColumn(isolatedNodes).forEach((node, rowIdx) => {
      positions.set(node.id, {
        x: CANVAS_START_X + isoColIdx * colStepX,
        y: CANVAS_START_Y + rowIdx * NODE_ROW_STEP_Y,
      });
    });
  }

  return positions;
}

/**
 * 跨角色智能节点布局计算：
 * - 有跨模块依赖边时，优先采用左→右 DAG 拓扑分层（配合右出左进正交折线彻底杜绝蜘蛛网）；
 * - 全栈无边或多域对照时按 frontend | contract | backend，单端无边按大域分列。
 */
function computeImpactNodePositions(
  nodes: ImpactNode[],
  edges: ImpactEdge[],
  projectRole: ProjectRole,
  domainMap: Map<string, ZoneDomain>,
): Map<string, NodePosition> {
  const positions = new Map<string, NodePosition>();
  if (nodes.length === 0) return positions;

  if (edges.length > 0) {
    return computeDagLayeredPositions(nodes, edges);
  }

  const distinctDomains = new Set(nodes.map((n) => n.domainId ?? 'infra'));
  const distinctRings = new Set(nodes.map((n) => n.ring));
  const hasFullstackPrimaryDomain = nodes.some(
    (n) => n.domainId === 'frontend' || n.domainId === 'contract' || n.domainId === 'backend',
  );

  // 策略 1：全栈同仓且跨多个大域 -> 左前端 / 中契约 / 右服务端，infra 居中偏下
  if (projectRole === 'fullstack' && distinctDomains.size > 1 && hasFullstackPrimaryDomain) {
    const feNodes: ImpactNode[] = [];
    const contractNodes: ImpactNode[] = [];
    const beNodes: ImpactNode[] = [];
    const infraNodes: ImpactNode[] = [];

    for (const node of nodes) {
      if (node.domainId === 'frontend') feNodes.push(node);
      else if (node.domainId === 'contract') contractNodes.push(node);
      else if (node.domainId === 'backend') beNodes.push(node);
      else infraNodes.push(node);
    }

    const mainBounds = layoutColumnGroups(
      [
        { baseColIndex: 0, nodes: feNodes },
        { baseColIndex: 1, nodes: contractNodes },
        { baseColIndex: 2, nodes: beNodes },
      ],
      DOMAIN_COLUMN_GAP,
      CANVAS_START_Y,
      positions,
    );

    if (infraNodes.length > 0) {
      const sortedInfra = sortNodesInColumn(infraNodes);
      // 底座区 2 个及以上节点采用双子列居中展开，避免把画布拉得过长
      const infraSubCols = sortedInfra.length >= 2 ? 2 : 1;
      const infraWidth = infraSubCols === 2 ? NODE_WIDTH * 2 + SUB_COLUMN_GAP : NODE_WIDTH;
      const defaultCenterX = CANVAS_START_X + NODE_WIDTH + DOMAIN_COLUMN_GAP + NODE_WIDTH / 2;
      const centerX = mainBounds.hasNodes
        ? (mainBounds.minX + mainBounds.maxRight) / 2
        : defaultCenterX;
      const infraStartX = Math.max(CANVAS_START_X, Math.round(centerX - infraWidth / 2));
      const infraStartY = mainBounds.hasNodes
        ? mainBounds.maxBottomY + FULLSTACK_INFRA_GAP_Y
        : CANVAS_START_Y;

      sortedInfra.forEach((node, idx) => {
        const subCol = idx % infraSubCols;
        const row = Math.floor(idx / infraSubCols);
        positions.set(node.id, {
          x: infraStartX + subCol * (NODE_WIDTH + SUB_COLUMN_GAP),
          y: infraStartY + row * NODE_ROW_STEP_Y,
        });
      });
    }

    return positions;
  }

  // 策略 2：单端项目（或全栈单域）存在多个 Ring -> 左→右按变更影响扩散链分列
  if (distinctRings.size > 1) {
    const ring0: ImpactNode[] = [];
    const ring1: ImpactNode[] = [];
    const ring2: ImpactNode[] = [];

    for (const node of nodes) {
      if (node.ring === 0) ring0.push(node);
      else if (node.ring === 1) ring1.push(node);
      else ring2.push(node);
    }

    layoutColumnGroups(
      [
        { baseColIndex: 0, nodes: ring0 },
        { baseColIndex: 1, nodes: ring1 },
        { baseColIndex: 2, nodes: ring2 },
      ],
      RING_COLUMN_GAP,
      CANVAS_START_Y,
      positions,
    );

    return positions;
  }

  // 策略 3：所有节点同处单一 Ring（如全在 Ring 0）-> 按大域分列，单列 > 4 自动双子列展开
  const col0: ImpactNode[] = [];
  const col1: ImpactNode[] = [];
  const col2: ImpactNode[] = [];

  for (const node of nodes) {
    const bucket = resolveSingleRoleDomainCol(node.domainId, domainMap);
    if (bucket === 0) col0.push(node);
    else if (bucket === 1) col1.push(node);
    else col2.push(node);
  }

  layoutColumnGroups(
    [
      { baseColIndex: 0, nodes: col0 },
      { baseColIndex: 1, nodes: col1 },
      { baseColIndex: 2, nodes: col2 },
    ],
    DOMAIN_COLUMN_GAP,
    CANVAS_START_Y,
    positions,
  );

  return positions;
}

export function ImpactGraphCanvas({ overview }: ImpactGraphCanvasProps) {
  const selectBlockInBlueprint = useReviewStore((s) => s.selectBlockInBlueprint);
  const drillDownToBlockInWorkbench = useReviewStore((s) => s.drillDownToBlockInWorkbench);

  const [edgeFilter, setEdgeFilter] = useState<EdgeFilter>('all');
  const [selectedEdge, setSelectedEdge] = useState<ImpactEdge | null>(null);
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);

  const projectRole: ProjectRole =
    overview.session.policySnapshot.config.projectRole ?? 'fullstack';
  const crossDomainFilterLabel = projectRole === 'fullstack' ? '仅跨前后端' : '仅跨层/跨模块';
  const hasZeroEdges = overview.impactGraph.edges.length === 0;
  const primaryCoverageNote = overview.coverage.notes[0];

  const domainMap = useMemo(
    () => new Map(overview.domains.map((d) => [d.id, d])),
    [overview.domains],
  );

  const filesByNodeKey = useMemo(
    () => groupCoreFilesByNodeKey(overview.filesMeta),
    [overview.filesMeta],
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

  // 仅在当前可见边集合内保留选中边证据浮窗，防止切换筛选或轮次时残留
  const activeSelectedEdge = useMemo(() => {
    if (!selectedEdge) return null;
    return filteredRawEdges.some((e) => e.id === selectedEdge.id) ? selectedEdge : null;
  }, [selectedEdge, filteredRawEdges]);

  const { flowNodes, flowEdges } = useMemo(() => {
    const positionMap = computeImpactNodePositions(
      overview.impactGraph.nodes,
      filteredRawEdges,
      projectRole,
      domainMap,
    );

    // 点击节点聚焦时，仅高亮该节点及其直接相邻的上下游节点与边，其余平滑淡化
    const relatedNodeIds = new Set<string>();
    const relatedEdgeIds = new Set<string>();
    if (focusedNodeId) {
      relatedNodeIds.add(focusedNodeId);
      for (const e of filteredRawEdges) {
        if (e.source === focusedNodeId || e.target === focusedNodeId) {
          relatedEdgeIds.add(e.id);
          relatedNodeIds.add(e.source);
          relatedNodeIds.add(e.target);
        }
      }
    }

    const nodes: Node[] = overview.impactGraph.nodes.map((n) => {
      const pos = positionMap.get(n.id) ?? { x: CANVAS_START_X, y: CANVAS_START_Y };
      const dom = n.domainId ? domainMap.get(n.domainId) : undefined;
      const isDanger = n.isProtected || n.isOutOfScope;
      const isDimmed = Boolean(focusedNodeId) && !relatedNodeIds.has(n.id);
      const isFocused = focusedNodeId === n.id;

      // 聚合该模块的核心改动文件名（最多 2 个 + 剩余计数）
      const nodeKey = n.blockId ?? n.id;
      const nodeFiles = filesByNodeKey.get(nodeKey) ?? [];
      const previewFiles = nodeFiles.slice(0, MAX_PREVIEW_FILES);
      const totalFilesForNode = Math.max(nodeFiles.length, n.changedFiles);
      const extraFileCount = Math.max(0, totalFilesForNode - previewFiles.length);
      const canDrillDown = Boolean(n.blockId) || n.id === '__unmapped__';

      return {
        id: n.id,
        position: pos,
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
        zIndex: 10,
        draggable: true,
        style: {
          width: NODE_WIDTH,
          padding: 0,
          background: 'transparent',
          border: 'none',
          opacity: isDimmed ? 0.24 : 1,
          transition: 'opacity 150ms ease',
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
                borderColor: isFocused
                  ? 'var(--accent-primary)'
                  : isDanger
                    ? 'var(--status-danger-border)'
                    : n.ring === 0
                      ? 'var(--accent-primary)'
                      : 'var(--border-strong)',
                borderWidth: isFocused ? 2 : 1,
                borderStyle: n.ring === 2 ? 'dashed' : 'solid',
              }}
              title={
                canDrillDown
                  ? `${n.label}（单击选中查看详情，双击进入该模块源码审阅）`
                  : n.label
              }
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
                {n.isProtected && (
                  <Lock size={11} style={{ color: 'var(--status-danger)' }} className="shrink-0" />
                )}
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

              {/* 模块核心改动文件预览（最多展示 2 个代表文件名 + 剩余计数） */}
              {previewFiles.length > 0 && (
                <div
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-subtle)',
                  }}
                  className="mt-0.5 flex flex-col gap-1 rounded border px-2 py-1"
                >
                  {previewFiles.map((file, fileIdx) => {
                    const isLastWithExtra =
                      fileIdx === previewFiles.length - 1 && extraFileCount > 0;
                    return (
                      <div
                        key={file.fileKey}
                        className="flex items-center justify-between gap-1.5 text-[10px] leading-tight"
                      >
                        <span className="flex min-w-0 items-center gap-1">
                          <FileCode2
                            size={10}
                            style={{
                              color:
                                file.triageTier === 'must_review'
                                  ? 'var(--domain-fe)'
                                  : 'var(--text-muted)',
                            }}
                            className="shrink-0"
                          />
                          <span
                            style={{ color: 'var(--text-secondary)' }}
                            className="font-mono-code truncate"
                            title={file.path}
                          >
                            {getFileBaseName(file.path)}
                          </span>
                        </span>
                        {isLastWithExtra && (
                          <span
                            style={{
                              color: 'var(--text-muted)',
                              backgroundColor: 'var(--surface-elevated)',
                              borderColor: 'var(--border-default)',
                            }}
                            className="tabular-nums shrink-0 rounded border px-1 py-px text-[9px] font-medium"
                          >
                            +{extraFileCount}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ),
        },
      };
    });

    // 为所有边预计算「绝对不穿卡片」的走廊与竖向通道槽位，并让并行边等距错开
    const colStepX = NODE_WIDTH + RING_COLUMN_GAP;
    const corridorGapMidOffset = EST_NODE_HEIGHT + (NODE_ROW_STEP_Y - EST_NODE_HEIGHT) / 2;
    const corridorBuckets = new Map<number, string[]>();
    const adjacentGutterBuckets = new Map<number, string[]>();
    const exitLaneCounter = new Map<number, number>();
    const entryLaneCounter = new Map<number, number>();
    const edgeCorridorChoice = new Map<string, number>();

    for (const e of filteredRawEdges) {
      const sPos = positionMap.get(e.source);
      const tPos = positionMap.get(e.target);
      if (!sPos || !tPos) continue;
      const sCol = Math.round((sPos.x - CANVAS_START_X) / colStepX);
      const tCol = Math.round((tPos.x - CANVAS_START_X) / colStepX);
      const sRow = Math.round((sPos.y - CANVAS_START_Y) / NODE_ROW_STEP_Y);
      const tRow = Math.round((tPos.y - CANVAS_START_Y) / NODE_ROW_STEP_Y);

      if (tCol === sCol + 1) {
        const list = adjacentGutterBuckets.get(sCol) ?? [];
        list.push(e.id);
        adjacentGutterBuckets.set(sCol, list);
      } else {
        // 第 0 行同层跨列走顶部走廊 (-1)，其余跨列/回指走两行之间的空隙走廊
        const cRow = sRow === 0 && tRow === 0 ? -1 : Math.min(sRow, tRow);
        edgeCorridorChoice.set(e.id, cRow);
        const list = corridorBuckets.get(cRow) ?? [];
        list.push(e.id);
        corridorBuckets.set(cRow, list);
      }
    }

    const edges: Edge<CorridorEdgeData>[] = filteredRawEdges.map((e) => {
      const stroke = e.isBoundaryViolation
        ? 'var(--status-danger)'
        : e.evidenceKind === 'explicit_contract'
          ? 'var(--domain-contract)'
          : e.evidenceKind === 'inferred_link'
            ? 'var(--status-warn)'
            : 'var(--domain-fe)';

      const dashed = e.isBoundaryViolation || e.evidenceKind === 'inferred_link';
      const isHighlighted =
        activeSelectedEdge?.id === e.id || (Boolean(focusedNodeId) && relatedEdgeIds.has(e.id));
      const isDimmed = Boolean(focusedNodeId) && !relatedEdgeIds.has(e.id);
      // 仅对违规红线、显式契约、或当前聚焦/选中的边显示标签，避免满屏重复的「源码依赖」遮挡节点
      const showLabel =
        e.isBoundaryViolation || e.evidenceKind === 'explicit_contract' || isHighlighted;

      const sPos = positionMap.get(e.source);
      const tPos = positionMap.get(e.target);
      let route: CorridorRouteMeta | undefined;
      if (sPos && tPos) {
        const sCol = Math.round((sPos.x - CANVAS_START_X) / colStepX);
        const tCol = Math.round((tPos.x - CANVAS_START_X) / colStepX);
        const sRight = sPos.x + NODE_WIDTH;
        const tLeft = tPos.x;

        if (tCol === sCol + 1) {
          const bucket = adjacentGutterBuckets.get(sCol) ?? [e.id];
          const idx = Math.max(0, bucket.indexOf(e.id));
          const ratio = (idx + 1) / (bucket.length + 1);
          const gutterSpan = Math.max(24, tLeft - sRight - 48);
          route = {
            mode: 'adjacent',
            exitX: sRight + 24 + gutterSpan * ratio,
          };
        } else {
          const cRow = edgeCorridorChoice.get(e.id) ?? -1;
          const bucket = corridorBuckets.get(cRow) ?? [e.id];
          const idx = Math.max(0, bucket.indexOf(e.id));
          const laneOffset = Math.max(-22, Math.min(22, (idx - (bucket.length - 1) / 2) * 11));
          const baseCorridorY =
            cRow === -1
              ? CANVAS_START_Y - 36
              : CANVAS_START_Y + cRow * NODE_ROW_STEP_Y + corridorGapMidOffset;

          const exitLane = exitLaneCounter.get(sCol) ?? 0;
          exitLaneCounter.set(sCol, exitLane + 1);
          const entryLane = entryLaneCounter.get(tCol) ?? 0;
          entryLaneCounter.set(tCol, entryLane + 1);

          route = {
            mode: 'corridor',
            exitX: sRight + 22 + (exitLane % 4) * 12,
            entryX: tLeft - 22 - (entryLane % 4) * 12,
            corridorY: baseCorridorY + laneOffset,
          };
        }
      }

      const labelText = showLabel
        ? e.isBoundaryViolation
          ? '违规依赖红线'
          : EVIDENCE_LABELS[e.evidenceKind]
        : undefined;

      return {
        id: e.id,
        type: 'corridor',
        source: e.source,
        target: e.target,
        zIndex: isHighlighted ? 15 : 1,
        animated: e.isBoundaryViolation || isHighlighted,
        style: {
          stroke,
          strokeWidth: e.isBoundaryViolation ? 2.2 : isHighlighted ? 2.2 : 1.5,
          strokeDasharray: dashed ? '6 4' : undefined,
          opacity: isDimmed ? 0.12 : isHighlighted ? 1 : 0.68,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
        },
        data: {
          rawEdge: e,
          route,
          labelText,
          labelColor: stroke,
        },
      };
    });

    return { flowNodes: nodes, flowEdges: edges };
  }, [
    overview.impactGraph.nodes,
    filteredRawEdges,
    domainMap,
    projectRole,
    filesByNodeKey,
    focusedNodeId,
    activeSelectedEdge?.id,
  ]);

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
              {
                id: 'cross_domain',
                label: `${crossDomainFilterLabel} (${overview.impactGraph.stats.crossDomainEdgeCount})`,
              },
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

      {/* 零边轻量提示横幅：说明未检测到跨模块导入边与分析覆盖范围，引导双击下钻看源码 */}
      {hasZeroEdges && (
        <div
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-default)',
          }}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 text-[11px]"
        >
          <span
            className="inline-flex items-center gap-1.5 font-medium"
            style={{ color: 'var(--text-primary)' }}
          >
            <Info size={12} style={{ color: 'var(--status-info)' }} className="shrink-0" />
            <span>
              当前改动模块间暂未检测到跨模块源码导入边（双击任意节点可直接查看该模块改动源码）
            </span>
          </span>
          {primaryCoverageNote && (
            <span style={{ color: 'var(--text-muted)' }}>
              覆盖说明：{primaryCoverageNote}
            </span>
          )}
        </div>
      )}

      {/* React Flow 画布 */}
      <div className="relative min-h-0 flex-1">
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          edgeTypes={IMPACT_EDGE_TYPES}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          onNodeClick={(_e, node) => {
            setFocusedNodeId((prev) => (prev === node.id ? null : node.id));
            const raw = overview.impactGraph.nodes.find((n) => n.id === node.id);
            if (raw?.blockId) {
              selectBlockInBlueprint(raw.blockId);
            } else if (raw?.id === '__unmapped__') {
              selectBlockInBlueprint('__unmapped__');
            }
          }}
          onNodeDoubleClick={(_e, node) => {
            const raw = overview.impactGraph.nodes.find((n) => n.id === node.id);
            if (raw?.blockId) {
              drillDownToBlockInWorkbench(raw.blockId);
            } else if (raw?.id === '__unmapped__') {
              drillDownToBlockInWorkbench('__unmapped__');
            }
          }}
          onEdgeClick={(_e, edge) => {
            const rawEdge = (edge.data as { rawEdge?: ImpactEdge } | undefined)?.rawEdge ?? null;
            setSelectedEdge(rawEdge);
          }}
          onPaneClick={() => {
            setSelectedEdge(null);
            setFocusedNodeId(null);
          }}
          proOptions={{ hideAttribution: true }}
        >
          <Background color="var(--border-subtle)" gap={20} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>

        {/* 底部选中边证据浮窗 */}
        {activeSelectedEdge && (
          <div
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: activeSelectedEdge.isBoundaryViolation
                ? 'var(--status-danger-border)'
                : 'var(--border-strong)',
            }}
            className="absolute right-4 bottom-4 left-14 z-10 flex items-center justify-between gap-4 rounded-md border px-3.5 py-2.5 text-xs shadow-xl"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <StatusBadge
                  tone={
                    activeSelectedEdge.isBoundaryViolation
                      ? 'danger'
                      : activeSelectedEdge.evidenceKind === 'explicit_contract'
                        ? 'contract'
                        : activeSelectedEdge.evidenceKind === 'inferred_link'
                          ? 'warn'
                          : 'fe'
                  }
                  icon={<Info size={10} />}
                >
                  {activeSelectedEdge.isBoundaryViolation
                    ? '架构依赖违规'
                    : EVIDENCE_LABELS[activeSelectedEdge.evidenceKind]}{' '}
                  · 置信度:{activeSelectedEdge.confidence}
                </StatusBadge>
                <span style={{ color: 'var(--text-primary)' }} className="truncate font-medium">
                  {activeSelectedEdge.evidenceText}
                </span>
              </div>
              {activeSelectedEdge.violationReason && (
                <div style={{ color: 'var(--status-danger)' }} className="mt-1 text-[11px]">
                  红线原因：{activeSelectedEdge.violationReason}
                </div>
              )}
            </div>

            {activeSelectedEdge.sourceFile && (
              <button
                type="button"
                onClick={() =>
                  drillDownToBlockInWorkbench(
                    null,
                    activeSelectedEdge.sourceFile,
                    activeSelectedEdge.sourceLine ?? null,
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
