import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { SafeGitAdapter } from '@adapters/git/safeGit';
import { ReviewAppService } from '@adapters/service/reviewAppService';
import { PrivateCasStore, SnapshotService } from '@adapters/snapshot/casSnapshotStore';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@ai-review.local',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@ai-review.local',
    },
  });
  return stdout.trim();
}

async function countFilesRecursive(dir: string): Promise<number> {
  let count = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) count += await countFilesRecursive(full);
    else count += 1;
  }
  return count;
}

describe('真实 Git 零污染快照、既有修改隔离与完整返工复审闭环', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('任务前既有修改严格隔离（S0->S1 不误报用户手改代码），且对目标仓库 .git 与工作区 0 污染', async () => {
    const repoDir = await makeTempDir('ai-review-repo-');
    const userDataDir = await makeTempDir('ai-review-data-');
    const outsideSecretFile = path.join(await makeTempDir('ai-review-outside-'), 'secret.txt');
    await fs.writeFile(outsideSecretFile, 'TOP_SECRET_DO_NOT_READ', 'utf8');

    await runGit(repoDir, ['init']);
    await fs.mkdir(path.join(repoDir, 'backend/payment'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'frontend/pages'), { recursive: true });
    await fs.writeFile(path.join(repoDir, 'backend/payment/pay.ts'), 'export const fee = 10;\n');
    await fs.writeFile(path.join(repoDir, 'frontend/pages/Home.tsx'), 'export const Home = () => 1;\n');
    await fs.writeFile(path.join(repoDir, 'frontend/pages/OldName.tsx'), 'export const RenamedMe = 42;\n');
    await runGit(repoDir, ['add', '.']);
    await runGit(repoDir, ['commit', '-m', 'init']);

    // 1. 任务开始前：用户自己手动修改了支付模块（未提交）
    await fs.writeFile(path.join(repoDir, 'backend/payment/pay.ts'), 'export const fee = 12; // user pre-existing\n');

    const statusBefore = await runGit(repoDir, ['status', '--porcelain=v1']);
    const gitObjectsBefore = await countFilesRecursive(path.join(repoDir, '.git/objects'));

    const service = new ReviewAppService({ userDataDir });
    try {
      const opened = await service.openRepository(repoDir);
      // 显式拍摄 S0 任务基线，允许仅改前端页面
      const s0Overview = await service.captureBaselineAndStartSession({
        repositoryId: opened.repository.id,
        title: '仅修改前端首页',
        requirementSummary: '只改 Home.tsx 并重命名 OldName.tsx，不动支付模块',
        allowedBlockIds: opened.blocksState
          .filter((b) => b.domainId === 'frontend')
          .map((b) => b.blockId),
      });

      // 验证 HEAD->S0 能准确看见用户的既有支付修改
      expect(s0Overview.compareMode).toBe('pre_existing');
      expect(s0Overview.filesMeta.map((f) => f.path)).toEqual(['backend/payment/pay.ts']);

      // 2. AI 执行编码：修改 Home.tsx、精确重命名 OldName->NewName、新建未跟踪文件，并放一个指向外部敏感文件的 symlink
      await fs.writeFile(path.join(repoDir, 'frontend/pages/Home.tsx'), 'export const Home = () => 2;\n');
      await fs.unlink(path.join(repoDir, 'frontend/pages/OldName.tsx'));
      await fs.writeFile(path.join(repoDir, 'frontend/pages/NewName.tsx'), 'export const RenamedMe = 42;\n');
      await fs.symlink(outsideSecretFile, path.join(repoDir, 'frontend/pages/evil-link.txt'));

      const statusMid = await runGit(repoDir, ['status', '--porcelain=v1']);
      const gitObjectsMid = await countFilesRecursive(path.join(repoDir, '.git/objects'));

      // 捕获 S1
      const s1Overview = await service.captureNextRound(s0Overview.session.id);

      // 核心断言 A：S0->S1 中绝对不能包含任务前用户手改的 backend/payment/pay.ts！
      const s1Paths = s1Overview.filesMeta.map((f) => f.path);
      expect(s1Paths).not.toContain('backend/payment/pay.ts');
      expect(s1Paths).toContain('frontend/pages/Home.tsx');
      expect(s1Paths).toContain('frontend/pages/NewName.tsx');

      // 核心断言 B：精确重命名被正确识别
      const renamedFile = s1Overview.filesMeta.find((f) => f.path === 'frontend/pages/NewName.tsx');
      expect(renamedFile?.status).toBe('renamed');
      expect(renamedFile?.oldPath).toBe('frontend/pages/OldName.tsx');

      // 核心断言 C：Symlink 只保存链接目标文本，绝未跟随读取外部机密文件内容
      const linkDetail = await service.getFileDiffDetail({
        sessionId: s1Overview.session.id,
        roundId: s1Overview.activeRound.id,
        compareMode: 'round_delta',
        targetId: s1Overview.target.id,
        filePath: 'frontend/pages/evil-link.txt',
      });
      const renderedText = linkDetail.hunks.flatMap((h) => h.lines.map((l) => l.content)).join('\n');
      expect(renderedText).not.toContain('TOP_SECRET_DO_NOT_READ');

      // 核心断言 D：目标 Git 仓库零污染（status 未变、.git/objects 文件数完全未增）
      const statusAfter = await runGit(repoDir, ['status', '--porcelain=v1']);
      const gitObjectsAfter = await countFilesRecursive(path.join(repoDir, '.git/objects'));
      expect(statusBefore).toContain('backend/payment/pay.ts');
      expect(statusAfter).toBe(statusMid);
      expect(gitObjectsAfter).toBe(gitObjectsMid);
      expect(gitObjectsMid).toBe(gitObjectsBefore);
    } finally {
      await service.close();
    }
  });

  it('内置真实 Git 全栈演示仓完整走通：S0隔离 -> S1越界拦截 -> 返工Prompt -> S2差量复审 -> CAS回收', async () => {
    const userDataDir = await makeTempDir('ai-review-demo-');
    const service = new ReviewAppService({ userDataDir });
    try {
      // 1. 加载真实 Git 演示仓（含 S0 既有数据库备注改动 + S1 AI 全栈改动）
      const r1 = await service.loadDemoWorkspace();
      expect(r1.isDemoWorkspace).toBe(true);
      expect(r1.activeRound.roundNumber).toBe(1);

      // S0->S1 中不应混入既有修改 backend/db/orderRepository.ts
      expect(r1.filesMeta.some((f) => f.path === 'backend/db/orderRepository.ts')).toBe(false);
      // 支付禁区与 UI 组件夹带私货均被精准拦截
      const payFile = r1.filesMeta.find((f) => f.path === 'backend/payment/paymentGateway.ts');
      expect(payFile?.isProtectedTouch).toBe(true);
      expect(payFile?.isOutOfScope).toBe(true);
      const btnFile = r1.filesMeta.find((f) => f.path === 'frontend/components/Button.tsx');
      expect(btnFile?.isOutOfScope).toBe(true);
      expect(r1.recommendedView).toBe('blueprint');

      // Phase 2 静态分析验证：真实演示仓精准捕获架构依赖红线、跨端契约破坏、测试弱化与静默吞错
      expect(r1.coverage.astDependencyStatus).toBe('complete');
      expect(r1.findings.some((f) => f.category === 'boundary_violation')).toBe(true);
      expect(r1.findings.some((f) => f.category === 'contract_breaking')).toBe(true);
      expect(r1.findings.some((f) => f.category === 'test_integrity')).toBe(true);
      expect(r1.findings.some((f) => f.category === 'error_swallowing')).toBe(true);

      // 2. 人工审核：认可 checkoutStore，标记 paymentGateway 文件及空 catch Finding 要求返工，生成结构化返工 Prompt
      const storeFile = r1.filesMeta.find((f) => f.path === 'frontend/store/checkoutStore.ts')!;
      await service.saveFileDecision({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        targetId: r1.target.id,
        filePath: storeFile.path,
        status: 'accepted',
        note: '前端状态计算逻辑合理',
        contentFingerprint: storeFile.contentFingerprint,
      });
      await service.saveFileDecision({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        targetId: r1.target.id,
        filePath: payFile!.path,
        status: 'rework_requested',
        note: '严禁修改支付核心通道，请完全回退',
        contentFingerprint: payFile!.contentFingerprint,
      });

      const emptyCatchFinding = r1.findings.find((f) => f.category === 'error_swallowing')!;
      await service.updateFindingStatus({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        anchorKey: emptyCatchFinding.anchor!.anchorKey,
        ruleId: emptyCatchFinding.anchor!.ruleId,
        targetId: emptyCatchFinding.anchor!.targetId,
        filePath: emptyCatchFinding.anchor!.filePath,
        symbolPath: emptyCatchFinding.anchor!.symbolPath,
        normalizedSnippetHash: emptyCatchFinding.anchor!.normalizedSnippetHash,
        contextHash: emptyCatchFinding.anchor!.contextHash,
        lineNumber: emptyCatchFinding.lineNumber,
        status: 'rework_requested',
        note: '禁止空 catch 吞错',
      });

      const prompt = await service.buildReworkPrompt({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
      });
      expect(prompt.itemCount).toBe(2);
      expect(prompt.markdown).toContain('backend/payment/paymentGateway.ts');
      expect(prompt.markdown).toContain('严禁修改支付核心通道');
      expect(prompt.markdown).toContain('禁止空 catch 吞错');

      // 3. 模拟 AI 按返工指令修复并捕获 S2（进入 R2 增量复审）
      const r2Delta = await service.simulateDemoAiFix(r1.session.id);
      expect(r2Delta.activeRound.roundNumber).toBe(2);
      expect(r2Delta.compareMode).toBe('round_delta');
      // S1->S2 增量仅包含被修复的 4 个文件，未动的 store/api/routes 不再打扰审阅者
      const r2Paths = r2Delta.filesMeta.map((f) => f.path).sort();
      expect(r2Paths).toEqual([
        'backend/payment/paymentGateway.ts',
        'frontend/components/Button.tsx',
        'frontend/pages/CheckoutPage.tsx',
        'tests/coupon.spec.ts',
      ]);
      // 原要求返工的支付文件现在已被修改 -> 自动标为 pending_verify（待人工复核确认）
      const payR2 = r2Delta.filesMeta.find((f) => f.path === 'backend/payment/paymentGateway.ts');
      expect(payR2?.anchorStatus).toBe('pending_verify');
      // 原标记返工的空 catch 已被修复且 AST 完整重扫未再命中 -> 转为 pending_verify（待人工确认已解决）
      const carryCatch = r2Delta.findings.find(
        (f) => f.anchor?.anchorKey === emptyCatchFinding.anchor!.anchorKey,
      );
      expect(carryCatch?.lifecycleStatus).toBe('pending_verify');

      // 4. 切换 S0->S2 任务累计视角：已回退的支付与按钮文件彻底消失，且未变的 checkoutStore 安全继承 accepted！
      const r2Cumulative = await service.getReviewOverview({
        sessionId: r1.session.id,
        roundId: r2Delta.activeRound.id,
        compareMode: 'task_cumulative',
      });
      expect(r2Cumulative.filesMeta.some((f) => f.path === 'backend/payment/paymentGateway.ts')).toBe(false);
      expect(r2Cumulative.filesMeta.some((f) => f.path === 'frontend/components/Button.tsx')).toBe(false);
      const storeCum = r2Cumulative.filesMeta.find((f) => f.path === 'frontend/store/checkoutStore.ts');
      expect(storeCum?.decisionStatus).toBe('accepted');
      expect(storeCum?.anchorStatus).toBe('exact');

      // 5. 存储统计与清理正常
      const stats = await service.getStorageStats();
      expect(stats.sqliteEngine).toBe('node:sqlite');
      expect(stats.casObjectCount).toBeGreaterThan(0);
    } finally {
      await service.close();
    }
  });

  it('PrivateCasStore 孤立对象垃圾回收精准保留被引用哈希并释放无引用文件', async () => {
    const casDir = await makeTempDir('ai-review-cas-');
    const cas = new PrivateCasStore(casDir);
    const keepHash = await cas.putObject(Buffer.from('keep-me'), true);
    const dropHash = await cas.putObject(Buffer.from('drop-me'), true);

    const gc = await cas.collectGarbage(new Set([keepHash]));
    expect(gc.removedCount).toBe(1);
    expect(await cas.getObject(keepHash)).not.toBeNull();
    expect(await cas.getObject(dropHash)).toBeNull();

    // 验证 SafeGitAdapter 拒绝含 .. 的路径越界
    const git = new SafeGitAdapter();
    await expect(git.readWorkingFileSafely(casDir, '../etc/passwd', 1024)).rejects.toThrow();
    void SnapshotService;
  });

  it('零污染审查最近一个 Commit、Root Commit 与多提交范围，且支持后续返工复审', async () => {
    const repoDir = await makeTempDir('ai-review-commit-repo-');
    const userDataDir = await makeTempDir('ai-review-commit-data-');

    await runGit(repoDir, ['init', '-b', 'main']);
    await fs.mkdir(path.join(repoDir, 'src', 'core'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'src', 'ui'), { recursive: true });

    // Commit 1 (Root Commit)
    await fs.writeFile(
      path.join(repoDir, 'src', 'core', 'math.ts'),
      'export function calcPrice(price: number): number {\n  return price;\n}\n',
      'utf8',
    );
    await runGit(repoDir, ['add', '.']);
    await runGit(repoDir, ['commit', '-m', 'chore: init math module']);

    // Commit 2
    await fs.writeFile(
      path.join(repoDir, 'src', 'ui', 'PriceTag.ts'),
      "import { calcPrice } from '../core/math';\nexport const renderPrice = (p: number) => calcPrice(p);\n",
      'utf8',
    );
    await runGit(repoDir, ['add', '.']);
    await runGit(repoDir, ['commit', '-m', 'feat: add PriceTag component']);

    // Commit 3 (Latest Commit: 修改 math.ts 并新增 util.ts，工作区提交后保持完全干净)
    await fs.writeFile(
      path.join(repoDir, 'src', 'core', 'math.ts'),
      'export function calcPrice(price: number, discount = 0): number {\n  return Math.max(0, price - discount);\n}\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(repoDir, 'src', 'core', 'format.ts'),
      'export const formatYuan = (v: number) => `¥${v}`;\n',
      'utf8',
    );
    await runGit(repoDir, ['add', '.']);
    await runGit(repoDir, ['commit', '-m', 'feat: support discount and currency formatting']);

    const statusBefore = await runGit(repoDir, ['status', '--porcelain']);
    expect(statusBefore).toBe('');

    const service = new ReviewAppService({ userDataDir });
    try {
      const initial = await service.openRepository(repoDir);
      // 干净工作区首次打开无未提交变更
      expect(initial.filesMeta).toHaveLength(0);

      // 1. 列出最近 Commit（倒序 3 条，最早的 Root Commit 无 parentOids）
      const commits = await service.listRecentCommits({
        repositoryId: initial.repository.id,
        limit: 10,
      });
      expect(commits).toHaveLength(3);
      expect(commits[0].subject).toBe('feat: support discount and currency formatting');
      expect(commits[0].parentOids).toHaveLength(1);
      expect(commits[2].subject).toBe('chore: init math module');
      expect(commits[2].parentOids).toHaveLength(0);

      // 2. 一键审查最近 1 个 Commit (HEAD~1 -> HEAD)
      const latestReview = await service.startCommitReviewSession({
        repositoryId: initial.repository.id,
        toRef: 'HEAD',
      });
      expect(latestReview.filesMeta.map((f) => f.path).sort()).toEqual([
        'src/core/format.ts',
        'src/core/math.ts',
      ]);
      expect(latestReview.coverage.astDependencyStatus).toBe('complete');
      expect(latestReview.fromSnapshotLabel).toContain(commits[1].shortOid);
      expect(latestReview.toSnapshotLabel).toContain(commits[0].shortOid);
      const mathDetail = await service.getFileDiffDetail({
        sessionId: latestReview.session.id,
        roundId: latestReview.activeRound.id,
        compareMode: latestReview.compareMode,
        targetId: latestReview.target.id,
        filePath: 'src/core/math.ts',
      });
      expect(mathDetail.hunks.length).toBeGreaterThan(0);

      // 3. 审查 Root Commit（无父提交，对比空仓库基线）
      const rootReview = await service.startCommitReviewSession({
        repositoryId: initial.repository.id,
        toRef: commits[2].oid,
      });
      expect(rootReview.filesMeta.map((f) => f.path)).toEqual(['src/core/math.ts']);
      expect(rootReview.filesMeta[0].status).toBe('added');

      // 4. 审查多提交范围 (Commit 1 -> Commit 3)
      const rangeReview = await service.startCommitReviewSession({
        repositoryId: initial.repository.id,
        fromRef: commits[2].oid,
        toRef: commits[0].oid,
      });
      expect(rangeReview.filesMeta.map((f) => f.path).sort()).toEqual([
        'src/core/format.ts',
        'src/core/math.ts',
        'src/ui/PriceTag.ts',
      ]);

      // 4.5 多 Commit 联查包含起点提交 (includeFromCommit: Commit 2 + Commit 3 完整合并，不能漏掉 Commit 2 的 PriceTag.ts)
      const inclusiveRangeReview = await service.startCommitReviewSession({
        repositoryId: initial.repository.id,
        fromRef: commits[1].oid,
        toRef: commits[0].oid,
        includeFromCommit: true,
      });
      expect(inclusiveRangeReview.filesMeta.map((f) => f.path).sort()).toEqual([
        'src/core/format.ts',
        'src/core/math.ts',
        'src/ui/PriceTag.ts',
      ]);
      expect(inclusiveRangeReview.fromSnapshotLabel).toContain(commits[1].shortOid);

      // 4.6 多 Commit 联查起点为 Root Commit 时也完整包含 Root Commit 自身新增文件
      const inclusiveRootRange = await service.startCommitReviewSession({
        repositoryId: initial.repository.id,
        fromRef: commits[2].oid,
        toRef: commits[1].oid,
        includeFromCommit: true,
      });
      expect(inclusiveRootRange.filesMeta.map((f) => f.path).sort()).toEqual([
        'src/core/math.ts',
        'src/ui/PriceTag.ts',
      ]);
      expect(inclusiveRootRange.filesMeta.every((f) => f.status === 'added')).toBe(true);

      // 5. 全程目标仓库 0 污染，且在最近 Commit 审查会话上继续返工修改工作区不误报基线漂移
      expect(await runGit(repoDir, ['status', '--porcelain'])).toBe('');
      await fs.writeFile(
        path.join(repoDir, 'src', 'core', 'format.ts'),
        'export const formatYuan = (v: number) => `¥${v.toFixed(2)}`;\n',
        'utf8',
      );
      const r2 = await service.captureNextRound(latestReview.session.id);
      expect(r2.activeRound.roundNumber).toBe(2);
      expect(r2.activeRound.baselineDrift).toBe(false);
      expect(r2.filesMeta.map((f) => f.path)).toEqual(['src/core/format.ts']);
    } finally {
      await service.close();
    }
  });
});
