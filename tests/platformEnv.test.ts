import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildMergedPathEnv,
  getDefaultCliSearchDirs,
  getDefaultGitSearchDirs,
  quoteWindowsCmdArg,
} from '@adapters/platform/platformEnv';

describe('跨平台环境与 Windows 兼容辅助工具', () => {
  it('合并 PATH 使用当前平台 path.delimiter 并去重', () => {
    const d = path.delimiter;
    const merged = buildMergedPathEnv(
      { PATH: `/a${d}/b` },
      ['/b', '/c'],
      { CUSTOM_FLAG: '1' },
    );
    const val = merged.PATH ?? merged.Path ?? '';
    expect(val.split(d)).toEqual(['/a', '/b', '/c']);
    expect(merged.CUSTOM_FLAG).toBe('1');
  });

  it('Windows cmd 参数转义正确包裹含空格与双引号的路径', () => {
    expect(quoteWindowsCmdArg('C:\\Program Files\\nodejs\\codex.cmd')).toBe(
      '"C:\\Program Files\\nodejs\\codex.cmd"',
    );
    expect(quoteWindowsCmdArg('model_reasoning_effort="medium"')).toBe(
      '"model_reasoning_effort=""medium"""',
    );
    expect(quoteWindowsCmdArg('')).toBe('""');
  });

  it('提供非空的 Git 与 CLI 默认搜索路径列表', () => {
    expect(getDefaultGitSearchDirs().length).toBeGreaterThan(0);
    expect(getDefaultCliSearchDirs().length).toBeGreaterThan(0);
  });
});
