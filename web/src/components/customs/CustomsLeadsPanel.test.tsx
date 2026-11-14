// @vitest-environment happy-dom

/**
 * T41「海关线索」面板组件测试（桌面桥用 mock 注入 window.sanshiEdge）。
 *
 * 钉住 6 件事：
 *  ① 无桌面桥 → 只出「需在桌面客户端使用」提示，不报错、不白屏、不伪造数据；
 *  ② 文件夹卡展示名称/路径/文件数/行数/买家数（数据来自桥，不是写死的）；
 *  ③ 草稿列表按 ICP 匹配度倒序（桌面端按 created_at 返回，这里必须重排）；
 *  ④ 确认入库后就地打「已入 CRM」徽标、确认/忽略按钮消失（不从列表抽走）；
 *  ⑤ 忽略后从「待确认」里移出；
 *  ⑥ 导出失败行 → 逐行 CSV、固定列序、UTF-8 带 BOM；桥没有行级明细时按钮禁用并说明。
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CustomsLeadsPanel } from './CustomsLeadsPanel';
import type { CustomsLeadDraft } from '@/utils/sanshi-edge';

const FOLDER = {
  id: 'folder-1',
  ownerUserId: 'u1',
  rootPath: 'D:/海关交付包/2026',
  displayName: '2026 德国客户数据',
  addedAt: '2026-03-01T02:00:00.000Z',
  lastScanAt: '2026-03-02T03:04:05.000Z',
  fileCount: 3,
  rowCount: 240,
  buyerCount: 12,
  scanStatus: 'done',
};

const STAT = {
  folderId: 'folder-1',
  fileCount: 3,
  filesOk: 2,
  filesFailed: 1,
  filesUnsupported: 0,
  rowCount: 240,
  rowFailed: 7,
  buyerCount: 12,
  lastScanAt: '2026-03-02T03:04:05.000Z',
  missing: false,
};

const draft = (over: Partial<CustomsLeadDraft> = {}): CustomsLeadDraft => ({
  id: 'd-1',
  folderId: 'folder-1',
  buyerKey: 'bk-1',
  companyName: 'Mueller Industries GmbH',
  country: 'Germany',
  hs6: '730719',
  lastTradeAt: '2026-03-02',
  amountRange: '10万–50万美元',
  scaleEstimate: '年采购约 30 万美元',
  icpScore: 82,
  reason: '近 6 个月 3 笔管件采购',
  pitch: '以 DN100 PN16 现货切入',
  status: 'pending',
  sourceModel: 'staff-customer-dev',
  confirmedCustomerId: null,
  createdAt: '2026-03-02T00:00:00.000Z',
  updatedAt: '2026-03-02T00:00:00.000Z',
  expiresAt: '2026-03-09T00:00:00.000Z',
  ...over,
});

const ok = <T,>(data: T) => Promise.resolve({ ok: true, data });

interface MockBridge {
  listFolders: ReturnType<typeof vi.fn>;
  stats: ReturnType<typeof vi.fn>;
  drafts: {
    create: ReturnType<typeof vi.fn>;
    list: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    confirm: ReturnType<typeof vi.fn>;
    dismiss: ReturnType<typeof vi.fn>;
  };
  errors?: { list: ReturnType<typeof vi.fn> };
  [key: string]: unknown;
}

let store: CustomsLeadDraft[] = [];

function installBridge(options: { withRowErrors?: boolean } = {}): MockBridge {
  store = [
    draft({ id: 'd-low', companyName: 'Low Score Ltd', icpScore: 41 }),
    draft({ id: 'd-high', companyName: 'High Score GmbH', icpScore: 93 }),
    draft({ id: 'd-mid', companyName: 'Mid Score AG', icpScore: 67 }),
  ];
  const bridge: MockBridge = {
    pickFolder: vi.fn(async () => ({ ok: true, data: null })),
    listFolders: vi.fn(async () => ok([FOLDER])),
    stats: vi.fn(async () => ok(STAT)),
    addFolder: vi.fn(async () => ok({ folderId: 'folder-1', alreadyAdded: false })),
    removeFolder: vi.fn(async () => ok({ ok: true })),
    relocateFolder: vi.fn(async () => ok({ ok: true })),
    scan: vi.fn(async () => ok({ filesTotal: 1, filesOk: 1, rowsInserted: 10 })),
    cancelScan: vi.fn(async () => ok({ ok: true, cancelled: true })),
    onScanProgress: vi.fn(() => () => {}),
    listBuyers: vi.fn(async () => ok([{ buyerKey: 'bk-1', tradeCount: 3, buyerName: 'x' }])),
    buyerDetail: vi.fn(async () => ok({})),
    searchRecords: vi.fn(async () => ok([])),
    drafts: {
      create: vi.fn(async () => ok({ created: 0, skipped: 0, ids: [] })),
      list: vi.fn(async (payload?: { status?: string }) => {
        const status = payload?.status ?? 'pending';
        return ok(status === 'all' ? [...store] : store.filter((d) => d.status === status));
      }),
      get: vi.fn(async () => ok(store[0])),
      confirm: vi.fn(async ({ id }: { id: string }) => {
        const target = store.find((d) => d.id === id)!;
        target.status = 'confirmed';
        target.confirmedCustomerId = 'cust-9';
        return ok({ draftId: id, customerId: 'cust-9', alreadyExists: false });
      }),
      dismiss: vi.fn(async ({ id }: { id: string }) => {
        const target = store.find((d) => d.id === id);
        if (target) target.status = 'dismissed';
        return ok({ ok: true });
      }),
    },
  };
  if (options.withRowErrors) {
    bridge.errors = {
      list: vi.fn(async () =>
        ok([
          {
            id: 'err-1',
            folderId: 'folder-1',
            folderName: FOLDER.displayName,
            fileId: 'file-1',
            relPath: '2026-03/orders.xlsx',
            rowNo: 12,
            // 桌面端存的摘要是 key=value 串（加密列解密后原样返回）
            reason: '交易日期无法识别',
            excerpt: '买家=Mueller GmbH | 日期=2026/13/45 | 金额=1,200 | HS=730719',
            createdAt: '2026-03-02T03:00:00.000Z',
          },
        ]),
      ),
    };
  }
  (window as unknown as { sanshiEdge?: unknown }).sanshiEdge = { customs: bridge };
  return bridge;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

// React 18/19 的 act 环境标记（happy-dom 下默认没有）
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  delete (window as unknown as { sanshiEdge?: unknown }).sanshiEdge;
  vi.restoreAllMocks();
});

/** 等异步加载落地（多次微任务刷新） */
async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function renderPanel(): Promise<void> {
  await act(async () => {
    root?.render(
      <MemoryRouter>
        <CustomsLeadsPanel />
      </MemoryRouter>,
    );
  });
  await flush();
}

const draftCards = (): HTMLElement[] =>
  Array.from(container!.querySelectorAll<HTMLElement>('[data-customs-draft]'));

const buttonByText = (text: string): HTMLButtonElement | undefined =>
  Array.from(container!.querySelectorAll('button')).find(
    (b) => (b.textContent ?? '').trim() === text,
  ) as HTMLButtonElement | undefined;

describe('① 无桌面端：只提示，不白屏不伪造', () => {
  test('渲染「需在桌面客户端使用」并说明数据不上云', async () => {
    await renderPanel();
    expect(container!.querySelector('[data-customs-desktop-only]')).toBeTruthy();
    expect(container!.textContent).toContain('海关线索需在桌面客户端使用');
    expect(container!.textContent).toContain('不上传云端');
    // 没有面板主体，也没有任何伪造的列表/数字
    expect(container!.querySelector('[data-customs-panel]')).toBeNull();
    expect(container!.querySelector('[data-customs-folder]')).toBeNull();
  });
});

describe('② 文件夹区 = 桥返回的真实数据', () => {
  test('名称/路径/文件数/行数/买家数/数据质量都来自桥', async () => {
    installBridge();
    await renderPanel();
    const card = container!.querySelector('[data-customs-folder]') as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain(FOLDER.displayName);
    expect(card.textContent).toContain(FOLDER.rootPath);
    expect(card.textContent).toContain('240'); // 行数
    expect(card.textContent).toContain('12'); // 买家数
    expect(card.textContent).toContain('失败 1 个文件');
    expect(card.textContent).toContain('失败行 7 行');
  });

  test('无文件夹 → 「还没添加数据文件夹」+ 主按钮', async () => {
    const bridge = installBridge();
    bridge.listFolders = vi.fn(async () => ok([]));
    (window as unknown as { sanshiEdge: { customs: MockBridge } }).sanshiEdge.customs.listFolders =
      bridge.listFolders;
    await renderPanel();
    expect(container!.querySelector('[data-customs-empty-folders]')).toBeTruthy();
    expect(container!.textContent).toContain('还没添加数据文件夹');
    expect(buttonByText('添加数据文件夹')).toBeTruthy();
  });
});

describe('③ 草稿按 ICP 匹配度倒序', () => {
  test('桌面端按时间返回，面板必须重排为 93 → 67 → 41', async () => {
    installBridge();
    await renderPanel();
    const names = draftCards().map((el) => el.getAttribute('data-customs-draft'));
    expect(names).toEqual(['d-high', 'd-mid', 'd-low']);
  });

  test('筛选切到「已确认」会按状态重新取数', async () => {
    const bridge = installBridge();
    await renderPanel();
    await act(async () => {
      (container!.querySelector('[data-customs-status-tab="confirmed"]') as HTMLElement).click();
    });
    await flush();
    expect(bridge.drafts.list).toHaveBeenCalledWith({ status: 'confirmed', limit: 200 });
  });
});

describe('④ 确认入库', () => {
  test('就地打「已入 CRM」，确认/忽略按钮消失，行不消失', async () => {
    const bridge = installBridge();
    await renderPanel();
    const first = draftCards()[0];
    expect(first.textContent).toContain('High Score GmbH');

    const confirmBtn = Array.from(first.querySelectorAll('button')).find(
      (b) => (b.textContent ?? '').trim() === '确认入库',
    ) as HTMLButtonElement;
    expect(confirmBtn).toBeTruthy();
    await act(async () => {
      confirmBtn.click();
    });
    await flush();

    expect(bridge.drafts.confirm).toHaveBeenCalledWith({ id: 'd-high' });
    const card = container!.querySelector('[data-customs-draft="d-high"]') as HTMLElement;
    expect(card.getAttribute('data-draft-status')).toBe('confirmed');
    expect(card.querySelector('[data-customs-confirmed-badge]')).toBeTruthy();
    expect(card.textContent).toContain('已入 CRM');
    // 不再有确认/忽略按钮
    const labels = Array.from(card.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());
    expect(labels).not.toContain('确认入库');
    expect(labels).not.toContain('忽略');
    // 有客户 ID → 给跳转入口，且是真链接（不是死链）
    const jump = card.querySelector('[data-customs-open-customer]') as HTMLElement;
    expect(jump.getAttribute('data-customs-open-customer')).toBe('cust-9');
  });
});

describe('⑤ 忽略', () => {
  test('忽略后从「待确认」列表移出', async () => {
    const bridge = installBridge();
    // happy-dom 没实现 window.confirm，直接替换（面板用它做二次确认）
    const confirmStub = vi.fn(() => true);
    (window as unknown as { confirm: () => boolean }).confirm = confirmStub;
    await renderPanel();
    expect(draftCards().length).toBe(3);

    const card = draftCards().find((el) => el.getAttribute('data-customs-draft') === 'd-mid')!;
    const ignoreBtn = Array.from(card.querySelectorAll('button')).find(
      (b) => (b.textContent ?? '').trim() === '忽略',
    ) as HTMLButtonElement;
    await act(async () => {
      ignoreBtn.click();
    });
    await flush();

    expect(bridge.drafts.dismiss).toHaveBeenCalledWith({ id: 'd-mid' });
    expect(
      draftCards().some((el) => el.getAttribute('data-customs-draft') === 'd-mid'),
    ).toBe(false);
    expect(draftCards().length).toBe(2);
  });
});

describe('⑥ 导出失败行', () => {
  test('桥没有行级明细 → 按钮禁用并说明原因（不伪造数据）', async () => {
    installBridge();
    await renderPanel();
    const btn = buttonByText('导出失败行')!;
    expect(btn).toBeTruthy();
    expect(btn.disabled).toBe(true);
    expect(container!.textContent).toContain('需升级客户端后可用');
  });

  test('有行级明细 → 逐行 CSV、固定列序、UTF-8 BOM', async () => {
    const bridge = installBridge({ withRowErrors: true });
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:mock';
    });
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = createObjectURL;
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = () => {};

    await renderPanel();
    const btn = buttonByText('导出失败行')!;
    expect(btn.disabled).toBe(false);
    await act(async () => {
      btn.click();
    });
    await flush();

    expect(bridge.errors!.list).toHaveBeenCalledWith({ folderId: 'folder-1', limit: 5000 });
    expect(blobs.length).toBe(1);
    const text = await blobs[0].text();
    expect(text.startsWith('\uFEFF')).toBe(true);
    const lines = text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    expect(lines[0]).toBe('文件夹名,文件相对路径,行号,失败原因,关键字段摘要');
    expect(lines.length).toBe(2);
    expect(lines[1]).toContain(FOLDER.displayName);
    expect(lines[1]).toContain('2026-03/orders.xlsx');
    // 行号紧跟在文件路径后面（第 3 列），证明「第 12 行」能被导出
    expect(lines[1]).toContain(',12,');
    expect(lines[1]).toContain('交易日期无法识别');
    // 关键字段摘要直接来自桌面端存的 excerpt（含逗号 → 必须整体加引号）
    expect(lines[1]).toContain('"买家=Mueller GmbH | 日期=2026/13/45 | 金额=1,200 | HS=730719"');
  });
});
