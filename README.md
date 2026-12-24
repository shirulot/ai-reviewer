<p align="center">
  <img src="./build/icon.svg" alt="AI Review Desktop" width="88" height="88" />
</p>

<h1 align="center">AI Review Desktop</h1>

<p align="center">
  <strong>Local Visual Code Review & Requirement Evolution Workbench for the AI Coding Era (macOS & Windows)</strong><br/>
  Stop reading hundreds of AI-generated diff lines one by one — review behavior flows, approve hidden AI decisions, enforce architecture redlines, and close the fix-and-re-review loop in 3 minutes.
</p>

<p align="center">
  <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-macOS%20arm64%20%7C%20Windows%20x64-0078D6" alt="macOS & Windows" />
  <img src="https://img.shields.io/badge/Electron-36-47848F?logo=electron&logoColor=white" alt="Electron 36" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Storage-Local%20SQLite%20%2B%20CAS-003B57?logo=sqlite&logoColor=white" alt="SQLite + CAS" />
</p>

---

## Why AI Review Desktop?

In the era of AI-assisted coding, a single prompt can produce dozens of files and thousands of lines of diff. Traditional line-by-line review no longer scales, while superficial spot-checking misses requirement drift, silent architectural decisions, and real production bugs.

**AI Review Desktop** elevates code review from line-by-line reading to four high-leverage decision planes:

1. **Did the implementation drift from requirements?** — Anchors against archived requirement specs, reconstructs code diffs into **Before vs. After behavior flows**, and flags scope creep immediately.
2. **What hidden decisions did AI make for you?** — Compresses sprawling diffs into 3–8 **AI Decision Cards** (caching, nullability, fallbacks, shared component changes) so you can approve or push revisions to the modification pool with one click.
3. **Are there real production bugs?** — Supports **Red-Blue Adversarial Dual-AI Review**: the Red team hunts for concrete failure modes while the Blue team cross-checks every claim against the real diff to strip away style nitpicks and false positives.
4. **Did AI cross architectural boundaries?** — Combines two-level architecture zones, multi-language static dependency graphs, protected-zone redlines, and zero-pollution incremental re-review.

---

## Visual Tour & Core Features

### 1. 3-Minute Executive Decision Briefing & Architecture Zone Overview
- **5-Section Modular Briefing**: Organized into `01 Behavior & Flow`, `02 Scope Creep`, `03 AI Decisions`, `04 Hard Evidence`, and `05 Contracts & Scenarios`, with sticky section navigation and tabbed/full-view toggle.
- **Red-Blue Adversarial Dual-AI Review**: Pair any two local official CLIs (e.g., `Codex` attack × `Antigravity agy` verify, or `DeepSeek dsh`) to filter out noise and surface only verifiable defects.
- **Report Handoff to AI ("Lazy Review" & Direct Fix)**: Too busy to read the full report? Click **Handoff to AI** to either copy/export a structured Markdown handoff prompt, run a read-only CLI triage summary, or directly dispatch an AI CLI to fix flagged items.
- **On-Demand Evidence Drawer**: Click any file badge inside a briefing card to slide out syntax-highlighted diff lines without losing context, or batch-approve all files once satisfied.

![Decision Briefing and Architecture Zone Overview](./docs/images/01-decision-briefing.png)

### 2. Interactive Impact Graph (Obstacle-Avoiding Corridor Routing)
- **Multi-Language Static Dependency Analysis**: Extracts cross-module dependency edges across **TypeScript / JavaScript**, **Kotlin / Java / Android XML**, **Swift**, **ArkTS (HarmonyOS)**, **Python**, **Go**, and **Dart**, plus OpenAPI / DTO explicit contract changes.
- **Clean DAG Layered Layout**: Automatically arranges upstream-to-downstream dependencies left-to-right with **corridor orthogonal routing** so edges travel exclusively through inter-row/column gutters and never cut across card content.
- **Visual Redlines & Interactive Focus**: Clearly distinguishes **Architecture Violations** (red dashed), **Explicit Contracts** (amber solid), and **Source Dependencies** (steel blue). Click any node to focus its direct neighborhood; double-click to drill straight into source review.

![Interactive Impact Graph with Corridor Routing](./docs/images/02-impact-graph.png)

### 3. Requirement Document Ingestion, Dual Archival & Mid-Stream Change Sync
- **Any Format & Recursive Folder Support**: Drop or pick individual files or nested folders — natively extracts `.md`, `.txt`, `.docx`, `.doc`, `.pdf`, `.xlsx`, `.pptx`, `.xmind`, `.html`, `.rtf`, `.json`, `.yaml`, and images (macOS `textutil` / `PDFKit` / `Vision` OCR; Windows built-in PowerShell `.NET ZipFile` & Python zero-Office extraction), while preserving absolute paths for any other binary format so local CLIs can read them directly.
- **CLI Structuring & Versioned Archival**: Read-only local CLI organizes raw specs into stable-ID requirements (`REQ-01`…), acceptance criteria, edge cases, constraints, and non-goals — archived in local SQLite + private Markdown (with optional sync into your repo docs).
- **Mid-Stream Requirement Change Sync**: When requirements change mid-sprint, feed the delta or updated docs — CLI merges into `v(N+1)`, preserves original IDs, generates an `Added / Modified / Deprecated` diff table, updates the review baseline, and lets you push deltas straight into the modification pool.

![Requirement Document Archival and Change Sync](./docs/images/03-requirements-archive.png)

### 4. Syntax-Highlighted Source Workbench, Modification Pool & Auto Re-Review
- **Zero-Pollution Snapshots & Multi-Commit Review**: Uses a private Content-Addressable Store (CAS) + SQLite to record task baseline (`S0`) and every round's snapshot with **zero writes to your Git repository**. Review uncommitted workspace changes, the latest commit, or any multi-commit range.
- **Multi-Platform Project Recognition**: Auto-detects and switches roles across Android, iOS, KMP, HarmonyOS, WeChat Mini Program, Flutter, Web Frontend, Desktop, Backend (Java / Kotlin / Go / Python / Node / Rust), and Full-Stack monorepos, plus paired frontend/backend cross-repo review.
- **Modification Pool + AI Fix + Second-Round Re-Review**: Send a single comment directly to a chosen AI CLI, or queue multiple items into the **Modification Pool** for batch execution. After edits land, capture the next incremental diff (`S1 → S2`) and trigger a targeted second-round AI re-review.

![Source Workbench with Protected Zone Redline and AI Fix](./docs/images/04-source-workbench.png)

---

## Native Cross-Platform Support (macOS & Windows)

- **macOS (Apple Silicon / arm64)**: Native `hiddenInset` title bar with macOS traffic lights, Keychain credential encryption, and native `textutil` / `PDFKit` / `Vision` OCR.
- **Windows 10 / 11 (x64 / arm64)**: Auto-hidden legacy menu bar, multi-size `icon.ico`, Windows DPAPI credential encryption, `windowsHide: true` zero-flash background subprocesses, `taskkill /T /F` process-tree cleanup, native `.exe` / `.cmd` / `.bat` CLI discovery, and zero-Office PowerShell `.NET ZipFile` document extraction.

---

## Supported AI Engines

Supports both **Local Official CLIs** (recommended) and **Direct API Keys**, all validated with strict Zod JSON schemas and automatic retry on malformed output:

| Channel | Supported Tools / Providers | Permissions & Safety |
| :--- | :--- | :--- |
| **Local Official CLIs** | `Antigravity CLI (agy)` · `OpenAI Codex CLI (codex)` · `DeepSeek CLI (dsh)` · `Claude Code CLI (claude)` | Invokes only official public headless CLI interfaces silently in the background without stealing focus. Review & requirement organizing enforce **read-only / plan mode**; workspace writes are enabled only when you explicitly trigger a fix. |
| **Direct API Keys** | `DeepSeek` · `OpenAI-Compatible` · `Google Gemini` · `Anthropic Claude` | API keys are encrypted via OS credential storage (macOS Keychain / Windows DPAPI) and never exposed to the renderer process. Includes token budget trimming and per-run / per-session cost caps. |

---

## Quick Start

### Prerequisites
- **Node.js** `>= 22` (uses built-in `node:sqlite`, zero C++ native module build pain)
- **Git** (macOS Git or [Git for Windows](https://git-scm.com/download/win))
- **OS**: **macOS (Apple Silicon)** or **Windows 10 / 11 (x64 / arm64)** (Linux also supported from source)
- **Optional (Recommended)**: At least one signed-in local official CLI (`agy`, `codex`, `dsh`, or `claude`), or any direct API key configured in **Settings**.

### Install & Run (macOS / Windows)

```bash
# 1. Clone the repository
git clone git@github.com:shirulot/ai-reviewer.git
cd ai-reviewer

# 2. Install dependencies
npm install

# 3. Run in development mode (Vite HMR + Electron desktop window)
npm run dev

# Or build for production and launch locally (PowerShell / CMD / zsh compatible)
npm run build && npm start
```

### Packaging Desktop Binaries

#### macOS (Apple Silicon)
```bash
# Build unpacked .app bundle (outputs to release/mac-arm64/AI Review.app)
npm run pack:mac

# Build .dmg installer
npm run pack:dmg

# Install to /Applications
cp -R "release/mac-arm64/AI Review.app" /Applications/
```

#### Windows (10 / 11)
```powershell
# Build NSIS installer (Setup.exe) + Portable single-file binary (Portable.exe)
npm run pack:win

# Build portable ZIP archive (also supports cross-packaging from macOS)
npm run pack:win:zip

# Build Windows ARM64
npm run pack:win:arm64
```

#### Automated GitHub Actions Dual-OS Releases
The repository includes [.github/workflows/release.yml](./.github/workflows/release.yml):
- Trigger **Actions → Build Desktop Releases (macOS & Windows) → Run workflow** to build Windows (`Setup.exe` + `Portable.exe` + `.zip`) and macOS (`.dmg`) artifacts in the cloud.
- Pushing a Git tag such as `v0.1.0` automatically creates a dual-OS GitHub Release.

### Zero-Friction Demo Mode

On the welcome screen, click **Try Real Git Full-Stack Demo Repo** to auto-generate a realistic local full-stack Git repository (`shop-fullstack`) complete with real commits, protected-zone violations, cross-module dependency edges, and rework flows — without touching any of your real repositories.

---

## Architecture

Strictly layered local-first architecture where core domain logic has **zero Electron dependencies** and is fully regression-tested headlessly in Vitest:

```mermaid
flowchart LR
  UI["Renderer UI (React 19 + Zustand + Tailwind)"] -->|Typed Preload Bridge| IPC["Electron Main IPC (Zod + Origin Guard)"]
  IPC --> SVC["ReviewAppService & RequirementWorkflowService"]
  SVC --> CORE["packages/core (Zero-Electron Domain Engine)"]
  SVC --> GIT["SafeGitAdapter & Private CAS Snapshot"]
  SVC --> DB["SQLite Worker (node:sqlite WAL)"]
  SVC --> WORKER["Analysis Worker (Multi-Lang AST / OpenAPI / Static Rules)"]
  SVC --> CLI["Local Official CLI Adapters (agy / codex / dsh / claude)"]
  SVC --> LLM["Direct LLM Adapters (DeepSeek / OpenAI / Gemini / Claude)"]
```

### Project Layout

```text
.
├── .github/workflows/        # Dual-OS (Windows + macOS) GitHub Actions release workflow
├── apps/desktop/
│   ├── main/                 # Electron main process & hardened IPC routing
│   ├── preload/              # Least-privilege typed contextBridge
│   └── renderer/             # React 19 UI (Briefing / Requirements / Source / Zones / Settings)
├── packages/
│   ├── core/                 # Pure domain layer (zones, impact analysis, static rules, schemas, prompts)
│   ├── adapters/             # Cross-platform env, safe Git, CAS, SQLite worker, doc extractor, CLI & LLM adapters
│   └── analysis-worker/      # Worker-thread static analysis & dependency graph engine
├── tests/                    # Vitest end-to-end & unit test suite
├── scripts/                  # Electron build & cross-platform launcher scripts
├── docs/                     # Architecture plan & README screenshots
└── build/                    # macOS (.icns) & Windows (.ico) app icons
```

---

## Development & Testing

```bash
# Full TypeScript typecheck (Renderer + Node/Electron)
npm run typecheck

# Run automated test suite (real Git repos, SQLite, multi-lang graph, red-blue review, cross-platform & requirement sync)
npm test
```

---

## Security & Privacy Boundaries

- **Local-First**: All review sessions, snapshots, requirement archives, and version history live in your local app data directory (SQLite + private CAS) — nothing is uploaded to any proprietary backend.
- **Zero Repository Pollution by Default**: Never runs destructive Git write commands (`git stash`, `git commit`, `git reset`) against your repository. Zone configs and requirement archives stay in private local storage unless you explicitly enable repo sync.
- **Least-Privilege Process Isolation**: `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, strict CSP, `senderFrame` origin checks, path-traversal guards, and Zod validation on every IPC handler.
- **Transparent AI Boundaries**: Local CLIs run in read-only sandbox/plan mode during review; direct API calls support optional secret redaction, pre-send preview, and hard cost caps.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :---: | :--- |
| `1` ~ `5` | Switch views: **Briefing / Requirements / Source / Zones / Settings** |
| `J` / `K` | Next / Previous changed file in Source Workbench |
| `D` | Toggle Unified / Split diff view |
| `A` / `R` | Quick-mark current file as **Approved** / **Rework Required** |
| `Esc` | Close active drawer or modal |

---

## Roadmap & Contributing

Issues and Pull Requests are welcome! Areas we are actively expanding:
- Deeper semantic AST parsing across more languages and build systems
- Linux desktop packaging (`AppImage` / `.deb`)
- Additional team zone templates and custom static rule packs

For the full architectural design background, see [docs/product-architecture-plan.md](./docs/product-architecture-plan.md).
