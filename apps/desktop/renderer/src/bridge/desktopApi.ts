/**
 * 渲染进程桌面桥接访问封装
 * 隔离 window.desktopBridge，确保缺少宿主环境时给出清晰诊断。
 */
import type { DesktopBridge } from '@core/domain/types';

declare global {
  interface Window {
    desktopBridge?: DesktopBridge;
  }
}

export function getDesktopBridge(): DesktopBridge {
  if (!window.desktopBridge) {
    throw new Error('未检测到 Electron DesktopBridge，请通过桌面客户端运行本应用。');
  }
  return window.desktopBridge;
}

export function hasDesktopBridge(): boolean {
  return Boolean(window.desktopBridge);
}
