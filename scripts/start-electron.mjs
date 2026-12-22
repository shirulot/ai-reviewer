/**
 * 跨平台生产态启动脚本（兼容 Windows PowerShell / CMD 与 macOS / Linux）
 * 避免在 Windows 下直接写 `AI_REVIEW_USE_BUILT=1 electron .` 触发环境变量语法错误。
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronBinary = require('electron');

const child = spawn(String(electronBinary), ['.'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    AI_REVIEW_USE_BUILT: '1',
  },
});

child.on('close', (code) => {
  process.exit(code ?? 0);
});
