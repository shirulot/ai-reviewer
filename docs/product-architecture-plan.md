# AI 时代可视化代码审查桌面端 — 产品与架构方案（v2.0 评审定稿）

> **版本状态**：v2.0（已完成两轮 Codex 只读架构审查与联合收敛，作为 Phase 1～3 的开发基线）
> **架构基线**：Electron + Vite + React + TypeScript（独立桌面端）｜前后端两级区片模型｜三主视图架构｜本地 SQLite + 私有 CAS 零污染快照｜Phase 3 实装 OpenAI-Compatible & Gemini 直连分析

---

## 1. 产品定位与核心原则

### 1.1 解决的核心问题
AI 编码让单次改动的 Diff 规模远超逐行人工阅读的带宽。本工具将 Code Review 重构为**三层信息深度（Zoom-in Review）**与**可连续复审的闭环工作台**：
1. **L1 方向与边界判断**：优先看清本次 AI 改动命中了哪些**前后端大域与内部小块**、是否出现范围越界/触碰受保护核心区、是否混入了任务开始前的已有修改、影响面有多大；大方向不对直接打回。
2. **L2 风险切片与证据核查**：脱离按字母平铺的文件树，按风险信号与证据来源（静态规则 / 契约分析 / 外部 Agent / 直连 LLM）优先审阅高风险片段，同时明确标出**哪些能力未覆盖、哪些文件未解析**，避免假安全感。
3. **L3 按需精读与连续返工闭环**：保留全部文件与局部 Diff 入口；将人工批注汇总为带上下文坐标的结构化返工 Prompt 交给编码 AI 修复，并在第 2、3…N 轮修复后**基于任务快照和稳定问题锚点执行增量复审**（已审且未变的代码自动折叠，已解决/仍存在/歧义问题清晰区分）。

### 1.2 三条不可动摇的底座原则（经 Codex 评审确立）
1. **任务基线可信**：不依赖“当前工作区全量 Diff”，通过不可变任务快照严格隔离“任务前已有修改”与“本轮新增修改”，且对目标 Git 仓库零污染。
2. **分析证据可信**：任何结论必须附带可追溯证据与 `AnalysisStatus`（`complete / partial / unsupported / failed / skipped`），明确区分“未发现风险”与“没有能力分析”；分离引擎建议与人工最终决定。
3. **连续审阅可信**：返工多轮后，审阅状态、返工事项与问题生命周期不因行号漂移而丢失；存在定位歧义时绝不自动继承“已通过”。

---

## 2. 关键架构决策记录（ADR-001 ~ ADR-004）

| 编号 | 决策主题 | 最终定稿方案 | 核心权衡理由 |
| :--- | :--- | :--- | :--- |
| **ADR-001** | **界面架构与首版范围** | 收敛为 **3 个核心主视图**（蓝图总览 / 聚焦审阅台 / 区片编排器）+ **1 个设置页**；**Phase 1 必须交付基于真实 Git 的可视化蓝图与审阅闭环**；`@xyflow/react` 交互式大图谱延至 Phase 2 | 既避免纯假数据空转，又确保 Phase 1 即具备“不看逐行 Diff 先看前后端小块边界”的核心差异化体验；小修复满足安全阈值时自动直达聚焦审阅台减少跳转摩擦 |
| **ADR-002** | **零污染任务快照机制** | 采用 **不可变 Git 基线（HEAD）+ 应用私有 CAS 稀疏覆盖层**（分别记录暂存区与工作区、保留删除墓碑与超限跳过记录）；抽象 `SnapshotStore / DiffEngine / RenameDetector` 接口 | 目标仓库 0 写入、不碰用户暂存区、不执行 `stash/commit/reset`、避开 Git Filter/LFS/Clean 副作用；独立于原仓库 GC，天然支持空间控制与按项目隐私清理 |
| **ADR-003** | **本地持久化分层** | **SQLite**（结构化业务状态，优先在 Phase 1 启动初始化时验证 Electron 内嵌运行时 `node:sqlite`，不可用则回退 `better-sqlite3`，运行于独立 DB Worker）+ **私有 CAS**（源码快照内容）+ **OS `safeStorage`**（API Key）+ **可选 `.ai-review/zones.json`**（仅存长期架构规则） | 彻底分离长期团队规则与短期个人任务态（零 Git 脏文件、防止被审查代码篡改白名单）；原生 SQLite 事务保障多实体联动一致性，避开 JSON 跨文件状态撕裂与 `sql.js` 全量内存序列化开销 |
| **ADR-004** | **多仓库与工作空间模型** | 建立 **Workspace 级 `ReviewSession`**，通过 `SessionTarget`（支持 `mutable` 改动目标与 `readonly_reference` 只读契约参考）关联多个 `Repository / Worktree`；Phase 1～2 业务层限制单 Target，数据模型从第一天起使用 `targetId + relativePath` | 前端/后端属于业务区片角色而非仓库固定类型；此模型既完美支持 Monorepo，又无需推翻表结构即可在后续扩展前后端分仓联合审查及“前端改动 + 后端只读契约对照” |

---

## 3. 核心审查领域模型

### 3.1 实体层级关系
```mermaid
flowchart TD
    WS["Workspace 工作空间"] --> REPOS["Repository[] 仓库列表"]
    WS --> SESS["ReviewSession 审查任务"]
    REPOS --> WT["Worktree 工作目录"]
    SESS --> ST["SessionTarget[] (首期限制 1 个, 支持 mutable / readonly_reference)"]
    ST -. "绑定" .-> WT
    SESS --> TS["TaskScope (本次任务白名单与需求摘要, 存本地 DB)"]
    SESS --> PS["PolicySnapshot (任务开始冻结的区片与红线规则快照)"]
    SESS --> RND["ReviewRound[] 审查轮次 (R1, R2, ...)"]
    RND --> SNAP["TargetSnapshot (S0基线 / S1 / S2...)"]
    RND --> CS["ChangeSet (S0->S1 / S1->S2 / S0->S2 / HEAD->S0)"]
    RND --> FND["Finding[] (带 StableAnchor、Evidence、AnalysisStatus)"]
    RND --> DEC["Decision[] (人工认可/忽略/接受风险/要求返工)"]
    RND --> RW["ReworkItem[] (聚合导出结构化返工指令)"]
```

### 3.2 任务基线与连续复审快照流
```text
HEAD ──(任务前已有修改)──▶ S0 任务开始基线快照
                            │  [第一轮 AI 编码]
                            ▼
                           S1 首轮审查快照  ──▶ 产出 R1 审阅决定 & 返工 Prompt
                            │  [AI 按返工清单修复]
                            ▼
                           S2 第二轮审查快照 ──▶ 跨轮次锚点匹配
```
- **四种可切换对比视角**：
  - `HEAD → S0`：显式标识任务开始前用户已有的未提交修改（不再误报为 AI 越界）；
  - `S0 → S1`：首轮任务增量改动；
  - `S1 → S2`：本轮返工新增变化（默认增量复审视角）；
  - `S0 → S2`：验证整个任务最终累计结果。
- **重要边界声明**：
  - 若任务开始前未主动创建 `S0`，工具明确提示“当前基于 Git 基线比较，无法可靠区分既有修改与 AI 修改”；
  - 若期间 `HEAD` 发生变化（切分支/Rebase/Commit），自动识别为**基线漂移（Baseline Drift）**并显式提示，不混作普通返工；
  - **规则防篡改**：任务开始时冻结 `PolicySnapshot`（含规则文件摘要）。若本轮 Diff 修改了 `.ai-review/zones.json`，界面显式告警“区片规则已变更”，默认仍按冻结快照审查，防止被审代码自行放宽白名单。

### 3.3 跨轮次稳定问题锚点与生命周期
行号仅用于展示与跳转，跨轮次问题定位采用组合稳定锚点：
```text
StableAnchor = ruleId + targetId + fileIdentity(含重命名映射) + symbolPath + normalizedSnippetHash + contextAnchor
```
- **匹配结果分级**：`exact`（精确命中）｜`migrated`（可信行号迁移）｜`ambiguous`（歧义，**强制人工复核，禁止自动继承通过**）｜`stale`（原区域消失或无法解析）。
- **问题生命周期**：`open`（待审） → `rework_requested`（要求返工） → `pending_verify`（待复核） → `resolved`（已解决）/ `still_present`（仍存在）/ `reopened`（复现）；同时独立区分人工终态：`accepted`（认可）、`dismissed`（忽略）、`risk_accepted`（已知风险接受）。
- **防误判约束**：扫描器未再次命中不足以单独判定 `resolved`（需排除规则被禁用、解析失败或文件被跳过等情况，否则标为 `unverified`）。

---

## 4. 前后端两级区片模型与可信分析边界

### 4.1 灵活的两级区片（默认前后端模板，支持自定义大域）
- 顶层提供 **4 大默认域（Domain）**：`frontend`（前端域）、`contract`（共享契约带）、`backend`（后端域）、`infra`（支撑与质量域），同时支持项目自定义 Domain（适配移动端/KMP/纯后端/SDK）。
- 每个大域内部细分为**小块（Block / Sub-Zone）**，如 `FE/页面路由`、`FE/UI组件`、`FE/状态管理`、`FE/API客户端`、`Contract/API DTO`、`BE/路由控制器`、`BE/鉴权中间件`、`BE/优惠券业务`、`BE/支付核心(受保护)`、`BE/DB Schema`、`QA/测试套件`。
- **零配置冷启动**：首次打开任意本地 Git 仓库**无需先写配置文件**，立即展示真实 Diff 与基于目录结构的自动推荐分组，用户可随时查看未归类文件并按需落盘为 `.ai-review/zones.json`。

### 4.2 正交小块状态（替代单一互斥枚举）
避免用单一枚举掩盖复合状态，每个小块独立表达以下正交维度：
```typescript
export interface BlockState {
  blockId: string;
  domainId: string;
  change: 'modified' | 'unchanged';
  scope: 'allowed' | 'out_of_scope' | 'unconfigured';
  impacted: boolean;
  protection: 'normal' | 'sensitive' | 'protected';
  violations: {
    scopeViolationCount: number;       // 修改范围越界
    dependencyViolationCount: number;  // 架构依赖红线违规
    protectedTouchCount: number;       // 受保护核心区触碰
  };
  analysisStatus: AnalysisStatus;
  riskCount: number;
  unreviewedFileCount: number;
}
```

### 4.3 跨前后端影响面：三类显式证据分级
彻底放弃“仅靠 `import` 图串起前后端”的假设，将所有影响边显式拆分为三类证据，均附 `evidenceKind`、`confidence`、`location` 与 `parseStatus`：
1. **源码依赖（`source_dependency`）**：基于 AST 与模块解析（Phase 2 首批高质量支持 TypeScript / JavaScript），区分导入关系与实际符号调用。
2. **显式契约依赖（`explicit_contract`）**：基于 OpenAPI / GraphQL Schema / Proto / 共享 TS Types 及生成客户端建立前后端绑定；字段删除/改类型结合方向（请求 vs 响应）与可选性判定潜在破坏性变更。
3. **推测性关联（`inferred_link`）**：基于 HTTP 方法、规范化路由前缀或 DTO 结构相似性推断，界面**强制标注低置信需人工确认**，绝不冒充确定调用链。

### 4.4 分析覆盖率模型与诚实表达
```typescript
export type AnalysisStatus = 'complete' | 'partial' | 'unsupported' | 'failed' | 'skipped';
```
- 每项风险发现统一包含：`observableFact`（可观察事实）、`riskExplanation`（风险解释）、`evidence`（定位与证据）、`severity`、`confidence`、`source`（`deterministic_rule | external_agent | llm_provider`）、`coverageNote`（未验证部分）。
- **测试完整性信号分层**（基于前后 AST 对比，Phase 2）：区分高可信信号（新增 `.skip`/禁用测试、删除完整用例）与疑似弱化需复核（精确断言改为宽泛断言、断言迁移至共享辅助函数）；无真实测试执行报告时，绝不展示“测试已验证通过”。
- **分离建议与结论**：`engineRecommendation`（引擎参考建议，存在关键分析 `unsupported/failed` 时不得自动建议 `approve`）与 `humanVerdict`（人工最终审查结论）严格分离。

---

## 5. 桌面端界面架构（3 主视图 + 1 设置页）

### 5.1 智能入口路由与防摩擦设计
默认根据本次任务规模与风险自动选择落点（同时支持用户锁定个人默认入口）：
```text
若 修改文件数 ≤ 3 且 有效变更行 ≤ 200 且 未触碰受保护小块 且 无范围越界 且 无已知契约风险
    → 直接进入【视图 2：聚焦审阅台】（顶部保留紧凑区片条）
否则
    → 进入【视图 1：蓝图总览】
```
- **跨视图上下文保持**：从蓝图点击“支付核心”进入聚焦审阅台时，自动带上小块筛选，返回蓝图恢复选中态与滚动位置；范围标记、批注、返工清单与审阅进度全局共享同一份 Session 状态。

### 5.2 导航与三大主视图布局
```text
┌────┬──────────────────────────────────────────────────────────────────────────┐
│    │ [Workspace/仓库 ▾] [Session #3 · R2 ▾] [对比: S1→S2 ▾]  [刷新快照] [返工(2)]│
├────┼──────────────────────────────────────────────────────────────────────────┤
│[蓝]│ 视图 1：蓝图总览 (Blueprint Overview) —— 核心差异化首屏                     │
│[审]│  · 顶部体检条：引擎建议 / 越界(FE/BE) / 保护区触碰 / 任务前既有修改 / 覆盖率  │
│    │  · 主区：前后端双域小块矩阵 (左 FE / 中 Contract / 右 BE / 底 Infra&QA)     │
│    │    Phase 1 即用真实 Git 数据点亮归属、增删行、越界、保护区、未审增量与未归类   │
│    │    Phase 2 叠加三类证据影响边与可选 @xyflow/react 交互影响图切换             │
│    │  · 右伴随栏：小块检查器 / 需求与范围速览（可一键打回整块或下钻审阅台）        │
│    ├──────────────────────────────────────────────────────────────────────────┤
│    │ 视图 2：聚焦审阅台 (Focused Review Workbench) —— 日常高频闭环工作区         │
│    │  · 顶部：紧凑区片快捷条 + [仅看未审/本轮新增] 开关 + 审阅进度                │
│    │  · 左栏可切：[风险切片] / [影响清单] / [全部文件(按前后端小块分组)]           │
│    │  · 右主区：证据卡片(事实/置信度/来源/覆盖边界) + 按需局部/完整 Diff(Unified/Split)│
│    │    + 批注与表态 [认可 A] [忽略] [接受风险] [要求返工 R]                      │
│────┼──────────────────────────────────────────────────────────────────────────┤
│[区]│ 视图 3：区片编排器 (Zone Studio, 置于导航下方弱化日常干扰)                   │
│[设]│  · 预置模板 + 自定义大域/小块 + Glob/排除/冲突优先级 + 架构红线 + 实时校验    │
│    │ 视图 4：设置页 (Engine, Privacy & LLM Settings)                            │
│    │  · 快照清理与隐私禁存策略 / 外部 Agent 协议导出与导入 / LLM Provider 配置     │
└────┴──────────────────────────────────────────────────────────────────────────┘
```

### 5.3 视觉与工程规范
- 精密工程审阅台风格，全量采用 CSS Semantic Design Tokens（严禁硬编码色值）；**首版先精打磨默认暗色主题（Slate Graphite）**，保留完整 Token 架构以便后续扩展亮色主题。
- 大域标识色与状态语义色正交分离；所有状态均以 **Icon + 语义文本 + 边框样式** 三重表达，支持键盘快捷键（`J/K`、`A/R`、`D`、`1-3`）。

---

## 6. 性能、安全、隐私与外部模型治理

### 6.1 分层按需加载与独立 Worker
- **UI 分层加载**：先返回文件元数据与统计摘要 → 点击时按需加载单文件 Diff → 大文件按 Hunk 分块加载与按需语法高亮；使用虚拟列表。
- **耗时隔离**：AST 解析、依赖追踪、静态扫描运行于独立 **Analysis Worker**；SQLite 读写置于独立 **DB Worker**（单写入者 + WAL），绝不阻塞 Electron 主进程与界面响应。切换任务时主动取消旧任务，杜绝陈旧结果串入。
- **特殊文件显式降级**：Lockfile 优先展示依赖增删摘要；生成代码默认折叠；二进制文件仅示类型/体积；超长单行/超大文件跳过昂贵解析并在 UI 显式标注 `skipped` 原因。

### 6.2 Electron 与 Git 信任边界（目标仓库视为不可信输入）
- **Electron 硬化**：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、严格 CSP、禁止任意新窗口与未授权导航；Preload 仅暴露最小权限类型化 `DesktopBridge`，主进程 IPC 严格校验调用来源、Zod 参数结构与已授权仓库路径白名单，防止符号链接越界读取仓库外文件；仓库源码、Diff、Markdown 与模型输出均按不可信文本安全渲染。
- **只读安全 Git 执行**：统一使用参数数组调用 Git（禁止 Shell 拼接），Ref 与路径分开校验并使用 `--` 分隔；强制设置 `GIT_OPTIONAL_LOCKS=0`、`--untracked-files=all`、`-z` 机器格式；通过 `-c diff.external=` / `-c core.fsmonitor=false` 等禁用仓库自定义外部执行钩子；配置超时、输出上限与进程清理；**严禁自动运行目标仓库内的构建脚本、测试或依赖安装**。

### 6.3 外部 Agent 协议与直连 LLM（Phase 3）数据治理
1. **外部 Agent 报告快照绑定**：导入 JSON 强制校验 `AnalysisProvenance`（`sessionId / snapshotId / diffDigest / policyDigest / analyzerVersion`）与体积上限；不匹配或已过期的报告仅可只读历史查阅，**绝不覆盖当前任务结论**。
2. **直连大模型发送前治理管道（OpenAI-Compatible & Gemini 实装，Anthropic 留扩展接口）**：
   ```text
   候选上下文 → 高敏文件/路径默认排除(.env/证书/密钥) → 新增与删除行敏感信息扫描与一致性占位符脱敏
             → 输入/输出 Token 与单次/任务累计费用上限检查 → 发送范围/目标/预估费用预览确认 → 受控主进程发起请求
   ```
   - 明确声明自动脱敏存在漏检风险，默认本地分析、外发必经用户显式触发；普通日志绝不记录原始源码与完整请求/响应；API Key 仅通过 OS `safeStorage` 存储。
   - **权限层 Prompt 注入防护**：模型零工具/命令/文件读取权限；输出须同时通过 Zod 结构校验与**文件路径/行号存在性校验**；禁止模型覆盖本地安全规则或人工结论；导出的返工 Prompt 同样对不可信代码片段与模型文本做边界隔离。

---

## 7. 模块架构与存储布局

```text
ai-review/
├── apps/desktop/
│   ├── main/                 # Electron 窗口、安全策略、IPC 路由、凭证与授权边界
│   ├── preload/              # 最小权限类型安全 DesktopBridge
│   └── renderer/             # React 19 + Tailwind v4 + Zustand (3 主视图 + 设置页)
├── packages/
│   ├── core/                 # 纯 TypeScript 领域核心 (零 Electron 依赖)
│   │   ├── domain/           # Workspace / Session / Target / Round / Finding / Decision
│   │   ├── schema/           # Zod 契约 (ZoneConfigV1 / ReviewBundle / Provenance)
│   │   ├── zones/            # 两级区片匹配、冲突规则、目录分组与架构红线
│   │   ├── matching/         # 跨轮次稳定问题锚点匹配与生命周期推演
│   │   ├── impact/           # 三类证据影响关系建模
│   │   ├── scanner/          # 证据化静态风险规则引擎
│   │   ├── merger/           # 确定性结果 + 语义报告融合器
│   │   └── prompt/           # 审查 Prompt 与结构化返工指令构造器
│   ├── adapters/
│   │   ├── git/              # 只读安全 Git 执行器
│   │   ├── snapshot/         # 私有 CAS 稀疏快照、DiffEngine 与 RenameDetector
│   │   ├── storage/          # SQLite (Migration / WAL / 单写管理) + CAS 垃圾回收
│   │   ├── parsers/          # TS/JS AST 解析器与显式契约解析 (Phase 2)
│   │   └── llm/              # OpenAI-Compatible & Gemini 适配器 + 脱敏与成本控制 (Phase 3)
│   └── analysis-worker/      # 独立分析 Worker (任务调度、取消、增量缓存)
```

> 本地存储根位于 `Electron userData/`：`review.sqlite`（业务元数据）、`snapshots/objects/`（CAS 源码内容，支持保留期清理与敏感项目禁用持久化）、`cache/analysis/`（可重建缓存）、`credentials/`（`safeStorage` 加密凭证）。目标项目仓库默认 **0 文件写入**，仅在用户主动导出团队区片配置时写入 `.ai-review/zones.json`。

---

## 8. 重排后的分阶段落地与量化验收

### 8.1 分阶段实施计划
| 阶段 | 核心交付内容 | 阶段验收重点 |
| :--- | :--- | :--- |
| **Phase 1：真实 Git 最小可视化审查闭环** | 1. Electron 安全底座 + 启动期 `node:sqlite` / `better-sqlite3` 实测选型与独立 DB Worker；<br>2. 只读安全 Git 读取（工作区/暂存区/未跟踪）+ 不可变基线与私有 CAS 稀疏快照（`S0/S1/S2`）；<br>3. 目录自动分组 + 基础两级区片匹配与任务白名单；<br>4. **视图 1 蓝图总览**（真实 Git 驱动前后端小块矩阵、越界、保护区、既有修改与未审增量）+ **视图 2 聚焦审阅台**（按需 Diff、批注、返工清单、结构化返工 Prompt）+ **基础区片编排器**；<br>5. 跨轮次基础差量复审 + 1 个小型真实 Git 示例仓库。 | 无需手写配置即可打开本机任意真实 Git 仓库；完成一次“建立 S0 基线 → AI 改动 → 蓝图看区片与越界 → 精读批注导出返工 Prompt → 修复后 S1→S2 增量复审”全闭环，且目标仓库 0 污染。 |
| **Phase 2：可信静态分析与三类证据影响面** | 1. 完整两级区片编排器（自定义 Domain、Glob 冲突优先级、架构依赖红线、PolicySnapshot 冻结告警）；<br>2. 独立 Analysis Worker + TypeScript/JavaScript 高质量 AST 解析 + 显式 API 契约分析（OpenAPI / 共享 TS Types）；<br>3. 证据化静态风险规则（测试断言前后 AST 对比、空 catch、依赖变化、硬编码等）+ `AnalysisStatus` 覆盖率显式展示；<br>4. 跨轮次稳定问题锚点匹配（exact/migrated/ambiguous/stale）+ 分层影响清单与 `@xyflow/react` 交互影响图；<br>5. 大 Diff / Lockfile / 二进制分层性能降级。 | 每条风险结论可追溯到具体证据与位置，每项未覆盖/不支持能力 100% 明确标出；固定真实 Git 标注测试集全部通过。 |
| **Phase 3：外部 Agent 协议 + 实装直连 LLM Provider** | 1. 外部 Agent JSON 手动导入与 `AnalysisProvenance` 快照绑定校验 + 一键复制标准审查 Prompt；<br>2. 实装 **OpenAI-Compatible** 与 **Gemini** 直连适配器（保留 Anthropic 扩展接口）+ `safeStorage` 加密存储 + 连接测试；<br>3. 发送前源码治理管道（高敏路径排除 + 新增/删除行脱敏 + Token/费用双限 + 发送内容预览确认 + 取消/重试与安全降级）；<br>4. 端到端回归与桌面端打包构建验证。 | 关闭所有模型服务时本地闭环依然 100% 可用；未授权外发 0 次；过期 Agent 报告不覆盖当前结论；直连 Provider 联调与单测回归通过；macOS 桌面包构建成功。 |

### 8.2 首版量化验收目标（将在原型阶段建立真实样本集实测校准）
| 验收维度 | 量化目标 |
| :--- | :--- |
| **冷启动摩擦** | 无需编写任何配置文件即可直接查看真实 Git Diff 与自动分组蓝图 |
| **目标仓库零污染** | 默认完整审查流程对目标仓库产生 `0` 个文件变更与 `0` 次 Git 暂存区/对象库写入 |
| **基线隔离准确性** | 覆盖脏工作区/暂存+未暂存混合/未跟踪/删除/重命名的固定基线测试样本 100% 通过 |
| **差量复审可靠性** | 未变化片段可继承审阅状态；存在定位歧义的匹配 0 例自动继承“已通过” |
| **诚实覆盖边界** | 不支持语言、超限跳过文件、解析失败项在界面 100% 显式标识 |
| **大改动首屏性能** | 100 文件 / 1 万行 Diff 下目标 `≤ 2s` 显示区片与文件摘要，大任务支持渐进加载与取消 |
| **静态规则精度** | Phase 2 首批人工标注样本精确率目标 `≥ 90%`，并同步报告召回率 |
| **隐私与一致性红线** | 未经用户预览确认的外发请求 `0` 次；快照不匹配的过期语义报告 `0` 次覆盖当前结论 |
