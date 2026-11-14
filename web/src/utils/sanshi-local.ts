// 桌面客户端（Electron）注入的本机能力桥 — 纯网页环境为 undefined。
// 与 desktop-client/src/web-preload.js 的 contextBridge 暴露字段一一对应。

export interface LocalPickedDocument {
  filePath: string;
  fileName: string;
  sizeBytes: number;
}

export interface SanshiLocalBridge {
  isDesktop: boolean;
  /** 打开本机「Sanshi-输出」目录（桌面设备节点工作目录，本地任务输出都在此） */
  openFolder: () => Promise<unknown>;
  /** 打开本机系统终端（Windows: cmd / macOS: Terminal / Linux: x-terminal-emulator） */
  openTerminal: () => Promise<unknown>;
  /** 用系统默认浏览器打开网址（而非 Electron 新开窗口） */
  openExternal: (url: string) => Promise<unknown>;
  /** 【T02 增量，可选】原生文件选择对话框 → 返回本机路径（内容零传输）；用户取消返回 null */
  pickDocument?: () => Promise<{ ok: boolean; data?: LocalPickedDocument | null; error?: string }>;
}

export function getSanshiLocal(): SanshiLocalBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { sanshiLocal?: SanshiLocalBridge }).sanshiLocal;
}
