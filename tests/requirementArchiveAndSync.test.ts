import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import type { LocalCliExecutorLike } from '@adapters/llm/localCliAdapters';
import {
  extractRequirementDocumentFile,
  extractRequirementPaths,
} from '@adapters/requirements/documentExtractor';
import { ReviewAppService } from '@adapters/service/reviewAppService';

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('需求文档投喂、CLI 整理、双轨留档与中途变更同步', () => {
  it('支持本地 Markdown/TXT 文档抽取，CLI 整理 v1 留档、同步仓库文档，并在中途变更后升级 v2 同步会话与修改池', async () => {
    const userDataDir = await makeTempDir('ai-review-req-data-');
    const sourceDocDir = await makeTempDir('ai-review-req-src-');
    const samplePrdPath = path.join(sourceDocDir, 'video-product-prd.md');
    await fs.writeFile(
      samplePrdPath,
      '# 短视频挂商品需求\n1. 播放页底部横向展示关联商品卡片，最多 5 张。\n2. 点击卡片跳转商品详情。\n',
      'utf8',
    );

    // 1. 验证本地文档抽取器
    const extracted = await extractRequirementDocumentFile(samplePrdPath);
    expect(extracted.fileName).toBe('video-product-prd.md');
    expect(extracted.format).toBe('md');
    expect(extracted.content).toContain('最多 5 张');

    const capturedPrompts: string[] = [];
    let callCount = 0;

    const mockCliExecutor: LocalCliExecutorLike = async (req) => {
      expect(req.mode).toBe('read-only');
      capturedPrompts.push(req.prompt);
      callCount += 1;

      if (callCount === 1) {
        return JSON.stringify({
          schemaVersion: '1.0',
          title: '短视频挂载商品卡片',
          summary: '在短视频播放页底部横向展示关联商品卡片，支持点击跳转详情。',
          items: [
            {
              id: 'REQ-01',
              title: '底部横向商品卡片列表',
              priority: 'p0',
              description: '在播放页底部展示关联商品横向列表，单条视频最多展示 5 张商品卡片。',
              acceptanceCriteria: ['商品列表为空时不渲染卡片区', '超过 5 个商品仅展示前 5 个'],
              edgeCases: ['无封面商品需展示默认占位图'],
              affectedBlockIds: ['fe-pages'],
              status: 'active',
            },
            {
              id: 'REQ-02',
              title: '商品卡片点击跳转',
              priority: 'p0',
              description: '点击任意商品卡片打开对应商品详情页。',
              acceptanceCriteria: ['点击携带正确商品 ID 跳转'],
              edgeCases: ['快速连点防重复打开'],
              affectedBlockIds: ['fe-pages'],
              status: 'active',
            },
          ],
          constraints: ['滑动切换视频时不得错乱显示上一个视频的商品封面'],
          nonGoals: ['本期不做购物车加购浮层'],
          openQuestions: ['商品下架时卡片是否置灰显示？'],
          recommendedBlockIds: ['fe-pages'],
          changeSummary: '初版整理留档',
          changeEntries: [],
          organizedMarkdown: '',
        });
      }

      // 第二次调用：中途变更同步（验证 CLI 拿到了上一版 REQ-01 / REQ-02 上下文）
      expect(req.prompt).toContain('REQ-01');
      expect(req.prompt).toContain('最多展示 8 张');

      return JSON.stringify({
        schemaVersion: '1.0',
        title: '短视频挂载商品卡片',
        summary: '在短视频播放页底部横向展示关联商品卡片（最多 8 张），支持点击跳转及下架态提示。',
        items: [
          {
            id: 'REQ-01',
            title: '底部横向商品卡片列表',
            priority: 'p0',
            description: '在播放页底部展示关联商品横向列表，单条视频上限由 5 张调整为最多展示 8 张。',
            acceptanceCriteria: ['商品列表为空时不渲染卡片区', '超过 8 个商品仅展示前 8 个'],
            edgeCases: ['无封面商品需展示默认占位图并取消旧图片异步请求'],
            affectedBlockIds: ['fe-pages'],
            status: 'modified',
            changeNote: '单视频卡片上限从 5 张提升到 8 张',
          },
          {
            id: 'REQ-02',
            title: '商品卡片点击跳转',
            priority: 'p0',
            description: '点击任意商品卡片打开对应商品详情页。',
            acceptanceCriteria: ['点击携带正确商品 ID 跳转'],
            edgeCases: ['快速连点防重复打开'],
            affectedBlockIds: ['fe-pages'],
            status: 'active',
          },
          {
            id: 'REQ-03',
            title: '下架商品态提示',
            priority: 'p1',
            description: '当商品已下架时展示“已下架”角标并禁用跳转，点击弹轻提示。',
            acceptanceCriteria: ['下架商品不可跳转详情并弹 Toast'],
            edgeCases: ['接口返回状态为空时默认按在售处理'],
            affectedBlockIds: ['fe-pages'],
            status: 'added',
            changeNote: '产品确认补充下架态处理',
          },
        ],
        constraints: ['滑动切换视频时不得错乱显示上一个视频的商品封面'],
        nonGoals: ['本期不做购物车加购浮层'],
        openQuestions: [],
        recommendedBlockIds: ['fe-pages'],
        changeSummary: '商品展示上限由 5 张改为 8 张，并新增下架商品置灰与 Toast 提示（REQ-03）。',
        changeEntries: [
          {
            itemId: 'REQ-01',
            title: '底部横向商品卡片列表',
            changeType: 'modified',
            beforeSummary: '最多展示 5 张商品卡片',
            afterSummary: '最多展示 8 张商品卡片',
            impactNote: '需同步调整列表截断上限与对应单测',
          },
          {
            itemId: 'REQ-03',
            title: '下架商品态提示',
            changeType: 'added',
            afterSummary: '下架商品显示角标、禁用跳转并提示',
            impactNote: '需补充 UI 状态分支与点击拦截逻辑',
          },
        ],
        organizedMarkdown: '',
      });
    };

    const service = new ReviewAppService({
      userDataDir,
      localCliExecutor: mockCliExecutor,
    });

    try {
      const initOverview = await service.loadDemoWorkspace();

      // 2. 初次投喂并交由 CLI 整理留档（同时开启同步到目标仓库留档文件）
      const organized = await service.organizeRequirementWithCli({
        repositoryId: initOverview.repository.id,
        sessionId: initOverview.session.id,
        toolId: 'agy',
        rawText: '群里补充：注意切换视频时别串图',
        attachments: [
          {
            fileName: extracted.fileName,
            filePath: extracted.filePath,
            format: extracted.format,
            content: extracted.content,
          },
        ],
        bindToSession: true,
        syncToRepoRelPath: '.ai-review/requirements/video-product.md',
      });

      expect(organized.detail.doc.currentVersion).toBe(1);
      expect(organized.detail.latestRevision.spec.items).toHaveLength(2);
      expect(organized.overview?.activeRequirement?.docId).toBe(organized.detail.doc.id);
      expect(organized.overview?.activeRequirement?.currentVersion).toBe(1);
      expect(organized.overview?.session.taskScope.requirementSummary).toContain('REQ-01');

      // 校验私有留档文件与目标仓库留档文件均已落盘
      const localV1Md = await fs.readFile(organized.detail.doc.localArchiveFilePath, 'utf8');
      expect(localV1Md).toContain('# 短视频挂载商品卡片');
      expect(localV1Md).toContain('REQ-01');

      const repoMdPath = path.join(
        initOverview.repository.rootPath,
        '.ai-review/requirements/video-product.md',
      );
      const repoV1Md = await fs.readFile(repoMdPath, 'utf8');
      expect(repoV1Md).toContain('`v1`');

      // 3. 中途需求变更同步（升级为 v2，同步会话、仓库留档与修改池）
      const synced = await service.syncRequirementChangeWithCli({
        docId: organized.detail.doc.id,
        sessionId: initOverview.session.id,
        toolId: 'codex',
        changeReason: '产品群临时调整上限并补下架态',
        rawChangeText: '最新决定：卡片最多展示 8 张；另外补充下架商品展示角标且点击弹 Toast 不跳转。',
        syncToSession: true,
        pushChangesToRework: true,
      });

      expect(synced.detail.doc.currentVersion).toBe(2);
      expect(synced.detail.revisions).toHaveLength(2);
      expect(synced.detail.latestRevision.spec.changeEntries).toHaveLength(2);
      expect(synced.addedReworkCount).toBe(2);

      // 会话上下文已同步为 v2 且含中途变更重点核查段
      expect(synced.overview?.activeRequirement?.currentVersion).toBe(2);
      expect(synced.overview?.session.taskScope.requirementSummary).toContain('中途变更重点核查 v2');
      expect(synced.overview?.session.taskScope.requirementSummary).toContain('REQ-03');

      // 修改池已收到 2 条需求变更联动任务
      const reqReworks = (synced.overview?.reworkItems ?? []).filter(
        (r) => r.reasonCategory === 'requirement_gap',
      );
      expect(reqReworks).toHaveLength(2);
      expect(reqReworks.some((r) => r.instruction.includes('REQ-01'))).toBe(true);
      expect(reqReworks.some((r) => r.instruction.includes('REQ-03'))).toBe(true);

      // 仓库留档文件已自动同步刷新到 v2 且带版本留档记录
      const repoV2Md = await fs.readFile(repoMdPath, 'utf8');
      expect(repoV2Md).toContain('`v2`');
      expect(repoV2Md).toContain('REQ-03');
      expect(repoV2Md).toContain('版本留档记录');

      // 历史列表可完整回溯 v1 和 v2
      const listed = await service.listRequirementDocs(initOverview.repository.id);
      expect(listed).toHaveLength(1);
      expect(listed[0].revisions.map((r) => r.version)).toEqual([1, 2]);
      expect(capturedPrompts).toHaveLength(2);
    } finally {
      await service.close();
    }
  });

  it('支持递归扫描需求文件夹与任意格式（含 .xlsx / .xmind / 未知二进制专有格式，并自动忽略噪声目录）', async () => {
    const reqFolder = await makeTempDir('ai-review-req-folder-');
    await fs.mkdir(path.join(reqFolder, '子模块'), { recursive: true });
    await fs.mkdir(path.join(reqFolder, 'node_modules', 'pkg'), { recursive: true });

    // 普通文本与未知扩展名文本
    await fs.writeFile(path.join(reqFolder, '说明.customspec'), '核心指标：响应时间 < 200ms', 'utf8');
    await fs.writeFile(path.join(reqFolder, '.DS_Store'), 'junk', 'utf8');
    await fs.writeFile(path.join(reqFolder, 'node_modules', 'pkg', 'ignored.md'), 'should ignore', 'utf8');

    // 未知二进制专有格式（如 .sketch / .fig）
    const sketchPath = path.join(reqFolder, '子模块', '首页原型.sketch');
    await fs.writeFile(sketchPath, Buffer.from([0x00, 0x01, 0x02, 0x89, 0x50, 0x4e, 0x47, 0x00]));

    // 生成真实 .xlsx 与 .xmind ZIP 包
    const xlsxPath = path.join(reqFolder, '子模块', '接口字段表.xlsx');
    const xmindPath = path.join(reqFolder, '需求脑图.xmind');
    const pyGen = `
import sys, zipfile, json
xlsx_p, xmind_p = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(xlsx_p, 'w') as z:
    z.writestr('xl/sharedStrings.xml', '<sst><si><t>字段名</t></si><si><t>商品ID</t></si><si><t>限购数量</t></si></sst>')
    z.writestr('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c t="s"><v>2</v></c><c><v>8</v></c></row></sheetData></worksheet>')
with zipfile.ZipFile(xmind_p, 'w') as z:
    z.writestr('content.json', json.dumps([{'title': '核心流程', 'rootTopic': {'title': '短视频带货', 'children': {'attached': [{'title': '横向商品卡'}, {'title': '下架商品提示'}]}}}] , ensure_ascii=False))
`;
    await execFileAsync('python3', ['-c', pyGen, xlsxPath, xmindPath]);

    const extracted = await extractRequirementPaths([reqFolder]);
    const names = extracted.map((e) => e.fileName);

    // 噪声文件与 node_modules 已被自动过滤
    expect(names.some((n) => n.includes('.DS_Store'))).toBe(false);
    expect(names.some((n) => n.includes('node_modules'))).toBe(false);

    // 4 个有效文件均成功加载且保留目录层级
    expect(extracted).toHaveLength(4);

    const customSpec = extracted.find((e) => e.fileName.endsWith('说明.customspec'))!;
    expect(customSpec.content).toContain('响应时间 < 200ms');

    const xlsxItem = extracted.find((e) => e.fileName.endsWith('子模块/接口字段表.xlsx'))!;
    expect(xlsxItem.content).toContain('字段名 | 商品ID');
    expect(xlsxItem.content).toContain('限购数量 | 8');

    const xmindItem = extracted.find((e) => e.fileName.endsWith('需求脑图.xmind'))!;
    expect(xmindItem.content).toContain('短视频带货');
    expect(xmindItem.content).toContain('下架商品提示');

    const sketchItem = extracted.find((e) => e.fileName.endsWith('子模块/首页原型.sketch'))!;
    expect(sketchItem.format).toBe('sketch');
    expect(sketchItem.content).toContain(sketchPath);
    expect(sketchItem.warning).toBeTruthy();
  });
});
