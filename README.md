<p align="center">
  <img src="./build/icon.svg" alt="AI Review Desktop" width="88" height="88" />
</p>

<h1 align="center">AI Review Desktop</h1>

<p align="center">
  <strong>面向 AI Coding 时代的本地可视化代码审查与需求演进桌面工作台（支持 macOS & Windows）</strong><br/>
  告别逐行盲读成百上千行 Diff —— 3 分钟审行为、拍板 AI 隐式决策、守住架构红线、闭环改码复审。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-macOS%20arm64%20%7C%20Windows%20x64-0078D6" alt="macOS & Windows" />
  <img src="https://img.shields.io/badge/Electron-36-47848F?logo=electron&logoColor=white" alt="Electron 36" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Storage-Local%20SQLite%20%2B%20CAS-003B57?logo=sqlite&logoColor=white" alt="SQLite + CAS" />
</p>

---

## 为什么需要 AI Review Desktop？

在 AI 编程时代，一次任务往往产出数十个文件、上千行代码。传统的「逐文件、逐行读 Diff」已经根本看不过来，而单纯抽查又容易漏掉方向偏差和线上硬伤。

**AI Review Desktop** 将代码审查从「逐行读实现」拉升到四个高杠杆决策平面：

1. **需求有没有改偏**：锚定留档需求文档，把代码变动还原为业务行为与流程图，一眼发现偏离和顺手夹带（Scope Creep）。
2. **AI 悄悄替你拍了哪些板**：把成百上千行 Diff 压缩成 3~8 张关键决策卡（缓存策略、异常兜底、字段可空性、共用组件改动等），逐卡拍板或打回修改池。
3. **有没有真实生产硬伤**：支持双 AI **红蓝对抗深度审查**，红方挑刺、蓝方对照真实 Diff 核验去噪，砍掉风格废话与误报，只保留可触发的真 Bug。
4. **有没有越界碰禁区**：通过两级架构区片蓝图、静态风险扫描、跨端契约变更检测与零污染增量复审，确保 AI 改在允许范围内。

---

## 核心特性

### 1. 3 分钟高层决策简报台（默认主视图）
- **行为与流程变化卡**：将零散文件按业务聚合为「改前 vs 改后」行为说明与步骤流（入口 → 处理 → 分支 → 兜底），附范围偏移雷达。
- **AI 隐式决策拍板卡**：显式列出 AI 未经确认做出的技术/产品选择及备选方案，支持一键 **同意此方案** 或 **改方案 → 自动入修改池**。
- **对外接缝契约 & 场景验收清单**：聚焦 API / DTO / UI Props / 路由埋点 / 存储配置等契约变化，列出已覆盖与缺失的边界场景，支持一句话补充遗漏场景直接入池。
- **按需滑出代码证据抽屉**：任意卡片点击「看证据代码」即在右侧滑出高亮 Diff 并定位目标行，无需跳离思考流；确认无阻塞后可一键 **整批放行全部文件**。

### 2. 红蓝对抗双 AI 深度审查
- 任选两个本机官方 CLI 组成对抗组合（例如 `Codex` 攻 × `Antigravity agy` 核验，或搭配 `DeepSeek dsh`）。
- **红方**全力挑刺并产出高抽象简报；**蓝方**对照真实 Diff 逐条实证核验，剔除主观风格吐槽与误报，展示过滤统计与最终实锤缺陷。

### 3. 需求文档投喂、版本留档与中途变更同步
- **全格式 + 文件夹递归投喂**：支持多选或直接拖入任意格式文件与嵌套需求文件夹——原生解析 `.md` / `.txt` / `.docx` / `.doc` / `.pdf` / `.xlsx` / `.pptx` / `.xmind` / `.html` / `.rtf` / `.json` / `.yaml` 等（macOS 走系统 `textutil`/`PDFKit`/`Vision` OCR；Windows 内置 PowerShell `.NET ZipFile` 与 Python 零 Office 依赖解析），任意其他专有/二进制格式自动保留绝对路径供本机 CLI 读取。
- **CLI 结构化整理与双轨留档**：本机 CLI（只读模式）将杂乱文档整理为带稳定编号（`REQ-01`…）、验收标准、边界条件、约束红线、Non-Goals 与待确认问题的规范档案；自动落盘 SQLite 版本快照与本地私有 Markdown（可选开启同步写入目标仓库文档目录）。
- **中途需求变更一键同步**：研发中途改需求时，输入变更说明或补传文档，CLI 自动对照上一版增量合并生成 `v(N+1)`，保留原条目 ID 并输出 `新增 / 修改 / 废弃` 前后对照表，同步刷新审查基准，并可一键将变更项推入修改池驱动 AI 改代码。

### 4. 架构区片蓝图、多 Commit 联查与闭环复审
- **多端项目识别与双仓联审**：自动识别并支持切换 Android、iOS、KMP、鸿蒙、微信小程序、Flutter、Web 前端、桌面端、服务端（Java / Kotlin / Go / Python / Node / Rust）与全栈同仓，支持关联前后端对照仓库联审。
- **零污染快照与多视角对比**：采用私有 CAS 对象库 + SQLite 记录任务基线（S0）与每轮快照，默认对目标 Git 仓库 **0 写入**；支持审查当前工作区未提交改动、一键审最近 Commit 或多 Commit 连续范围联查。
- **修改池 + 指定 AI 修改 + 自动二审**：支持单条立即让指定 CLI 修改，或批量加入「修改池」统一提交改码；改动落盘后自动抓取下一轮增量 Diff，并支持一键指定 AI 执行二次审核与问题自动闭环。

---

## 跨平台原生适配（macOS & Windows）

- **macOS (Apple Silicon / arm64)**：沉浸式 `hiddenInset` 标题栏与原生红绿灯布局、macOS Keychain 凭据加密、原生 `textutil` / `PDFKit` / `Vision` 中英文图片 OCR。
- **Windows 10 / 11 (x64 / arm64)**：自动隐藏旧式英文菜单栏与自适应标题栏、内置多尺寸 `icon.ico`、Windows DPAPI 凭据加密、全子进程 `windowsHide: true` 后台零 CMD 黑窗、`taskkill /T /F` 进程树清理、自动识别 `;` 分隔符与 `Path`/`PATH` 大小写、原生支持 `.exe` / `.cmd` / `.bat` 本机 CLI，以及内置 PowerShell `.NET ZipFile` 零依赖解析 Office/XMind 文档。

---

## AI 引擎接入支持

应用支持 **本机官方 CLI**（推荐）与 **直连 API Key** 两种模式，均经过严格的 JSON Schema（Zod）结构校验与自动纠错重试：

| 接入通道 | 支持工具 / 提供商 | 权限与安全机制 |
| :--- | :--- | :--- |
| **本机官方 CLI** | `Antigravity CLI (agy)` · `OpenAI Codex CLI (codex)` · `DeepSeek CLI (dsh)` · `Claude Code CLI (claude)` | 仅调用官方公开无头命令行接口，后台静默执行不抢焦点；审查与需求整理强制 **只读沙箱/规划模式**，仅在用户显式点击修改时开启工作区写入。 |
| **直连 API Key** | `DeepSeek` · `OpenAI-Compatible` · `Google Gemini` · `Anthropic Claude` | API Key 经操作系统安全凭证存储（macOS Keychain / Windows DPAPI）加密保管，永不向渲染层暴露明文；内置 Token 预算裁剪与单次/会话费用上限护栏。 |

---

## 快速开始

### 环境要求
- **Node.js** `>= 22`（利用原生 `node:sqlite`，零 C++ 原生模块编译痛点）
- **Git**（macOS 系统 Git 或 [Git for Windows](https://git-scm.com/download/win)）
- **操作系统**：**macOS (Apple Silicon)** 或 **Windows 10 / 11 (x64 / arm64)**（Linux 亦支持源码运行）
- **可选（推荐）**：至少安装并登录一个本机官方 CLI（如 `agy`、`codex` 或 `dsh`），或在应用「设置」中配置任意直连 API Key。

### 安装与开发运行（macOS / Windows 通用）

```bash
# 1. 克隆仓库
git clone git@github.com:shirulot/ai-reviewer.git
cd ai-reviewer

# 2. 安装依赖
npm install

# 3. 启动完整开发模式（同时拉起 Vite 渲染热更新与 Electron 桌面窗口）
npm run dev

# 或先生产构建，再本地启动（跨平台兼容 PowerShell / CMD / zsh）
npm run build && npm start
```

### 打包桌面端应用

#### macOS（Apple Silicon）
```bash
# 生成 .app 目录包（输出至 release/mac-arm64/AI Review.app）
npm run pack:mac

# 生成 .dmg 安装镜像
npm run pack:dmg

# 安装到应用程序目录
cp -R "release/mac-arm64/AI Review.app" /Applications/
```

#### Windows（10 / 11）
```powershell
# 在 Windows 上生成 NSIS 安装向导（Setup.exe）+ 绿色单文件便携版（Portable.exe）
npm run pack:win

# 仅打包免安装绿色压缩包（AI-Review-0.1.0-win-x64.zip，在 macOS 上也可直接交叉打包）
npm run pack:win:zip

# 打包 Windows ARM64 版本
npm run pack:win:arm64
```

#### GitHub Actions 双端自动构建发版
仓库已内置 [.github/workflows/release.yml](./.github/workflows/release.yml)：
- 在 GitHub 仓库的 **Actions → Build Desktop Releases (macOS & Windows) → Run workflow** 点击一次，即可云端同时编译 Windows（`Setup.exe` + `Portable.exe` + `.zip`）与 macOS（`.dmg`）产物；
- 推送形如 `v0.1.0` 的 Git Tag 时自动发布双端 GitHub Release。

### 零门槛体验

启动应用后，如果暂时不想打开真实业务仓库，可直接点击欢迎页的 **「一键体验真实 Git 全栈演示仓」**，应用会在本地私有目录自动生成一个包含真实 Git 提交、越界改动与返工流程的全栈演示仓库。

---

## 工程架构

项目采用严格分层的本地优先架构，核心领域逻辑与 Electron 桌面壳完全解耦，所有核心流程均可脱离 UI 在 Vitest 中进行全链路回归测试：

```mermaid
flowchart LR
  UI["Renderer UI (React 19 + Zustand + Tailwind)"] -->|Typed Preload Bridge| IPC["Electron Main IPC (Zod + Origin Guard)"]
  IPC --> SVC["ReviewAppService & RequirementWorkflowService"]
  SVC --> CORE["packages/core (零 Electron 依赖领域引擎)"]
  SVC --> GIT["SafeGitAdapter & Private CAS Snapshot"]
  SVC --> DB["SQLite Worker (node:sqlite WAL)"]
  SVC --> WORKER["Analysis Worker (TS AST / OpenAPI / Static Rules)"]
  SVC --> CLI["Local Official CLI Adapters (agy / codex / dsh / claude)"]
  SVC --> LLM["Direct LLM Adapters (DeepSeek / OpenAI / Gemini / Claude)"]
```

### 目录结构

```text
.
├── .github/workflows/        # GitHub Actions 双端（Windows + macOS）自动构建发版工作流
├── apps/desktop/
│   ├── main/                 # Electron 主进程入口与安全 IPC 路由
│   ├── preload/              # 最小权限类型化 contextBridge
│   └── renderer/             # React 19 桌面界面（简报 / 需求 / 源码 / 区片 / 设置）
├── packages/
│   ├── core/                 # 零 Electron 依赖纯领域层（区片匹配、影响分析、静态扫描、Schema、Prompt）
│   ├── adapters/             # 跨平台环境、Git 安全封装、CAS 快照、SQLite Worker、文档抽取、CLI & LLM 适配器
│   └── analysis-worker/      # 独立线程静态分析与依赖图计算引擎
├── tests/                    # Vitest 端到端与单元测试套件
├── scripts/                  # Electron 构建与跨平台启动脚本
├── docs/                     # 产品架构与设计评审文档
└── build/                    # macOS (.icns) 与 Windows (.ico) 应用图标资源
```

---

## 开发验证

```bash
# 全量 TypeScript 类型检查（渲染层 + Node/Electron 层）
npm run typecheck

# 运行自动化测试套件（包含真实 Git 仓库、SQLite、红蓝对抗、跨平台适配与需求变更同步测试）
npm test
```

---

## 安全与隐私边界

- **本地优先（Local-First）**：所有审查状态、快照、需求留档与版本历史均存储在本地应用数据目录（SQLite + 私有 CAS），不上传至任何第三方自有后端。
- **默认零仓库污染**：不对目标 Git 仓库执行 `git stash` / `git commit` / `git reset` 等破坏性写操作；区片配置与需求留档默认存放在应用私有目录，仅在用户显式开启导出/同步时才写入目标仓库指定路径。
- **最小权限进程隔离**：渲染进程禁用 Node 集成，仅通过 Preload 暴露强类型 IPC；所有主进程入口均经过 `senderFrame` 校验、路径穿越防护与 Zod 参数校验。
- **透明的 AI 调用边界**：本机 CLI 严格使用官方公开命令行参数与只读沙箱；直连 API 支持可选敏感脱敏与发送前预览确认，并强制执行单次与会话费用上限。

---

## 常用快捷键

| 快捷键 | 功能 |
| :---: | :--- |
| `1` ~ `5` | 依次切换：**简报 / 需求 / 源码 / 区片编排 / 设置** |
| `J` / `K` | 在源码视图中切换下一个 / 上一个改动文件 |
| `D` | 切换 Unified / Split Diff 视图 |
| `A` / `R` | 源码视图快速标记当前文件 **认可** / **要求返工** |
| `Esc` | 关闭当前打开的抽屉或弹窗 |

---

## 路线图与贡献

欢迎提交 Issue 或 Pull Request 交流改进思路，包括但不限于：
- 更多语言的静态 AST 依赖解析（Kotlin / Swift / Go / Python 等）
- Linux 桌面安装包（AppImage / deb）适配
- 更多自定义审查规则与团队区片模板

如需了解完整架构设计背景，可阅读 [docs/product-architecture-plan.md](./docs/product-architecture-plan.md)。
