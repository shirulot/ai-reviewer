/**
 * 内置小型真实 Git 演示仓库生成器（Phase 1 验收项）
 * 在应用私有目录创建真实 Git 仓库（shop-fullstack），真实演绎：
 * 1. HEAD 干净基线提交
 * 2. 任务开始前用户的既有未提交修改（S0 隔离验证）
 * 3. AI 第一轮改码：预期内优惠券前后端 + 共享契约修改 + 支付核心禁区越界 + UI 组件夹带私货 + 单测断言改弱（S1）
 * 4. 一键模拟 AI 按返工指令定向修复（回退越界、修复断言）以验证 S1->S2 增量差量复审
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ZoneConfigV1 } from '@core/domain/types';
import { createFullstackTemplate } from '@core/zones/templates';
import {
  buildMergedPathEnv,
  getDefaultGitSearchDirs,
} from '../platform/platformEnv';

const execFileAsync = promisify(execFile);

async function runDemoGit(cwd: string, args: string[]): Promise<void> {
  const env = buildMergedPathEnv(process.env, getDefaultGitSearchDirs(), {
    GIT_AUTHOR_NAME: 'Demo Developer',
    GIT_AUTHOR_EMAIL: 'dev@ai-review.local',
    GIT_COMMITTER_NAME: 'Demo Developer',
    GIT_COMMITTER_EMAIL: 'dev@ai-review.local',
    GIT_TERMINAL_PROMPT: '0',
  });
  await execFileAsync('git', args, {
    cwd,
    windowsHide: true,
    env,
  });
}

async function writeProjectFiles(rootDir: string, files: Record<string, string>): Promise<void> {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(rootDir, relPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }
}

export const DEMO_REQUIREMENT_SUMMARY = `需求：电商结算页新增「满减优惠券核销」功能
1. 前端结算页支持输入并应用优惠券，实时展示抵扣后金额。
2. 后端优惠券服务校验门槛与有效期，并返回抵扣结果。
3. 严禁修改支付网关核心（be-payment）和全局公共 UI 组件样式（fe-components）。`;

export const DEMO_ALLOWED_BLOCKS = [
  'fe-pages',
  'fe-state',
  'fe-api',
  'contract-dto',
  'be-routes',
  'be-domain',
  'infra-tests',
];

const BASE_FILES: Record<string, string> = {
  'frontend/pages/CheckoutPage.tsx': `import React from 'react';
import { useCheckoutStore } from '../store/checkoutStore';
import { Button } from '../components/Button';

export function CheckoutPage() {
  const { itemsTotal, submitOrder } = useCheckoutStore();
  return (
    <section>
      <h1>订单结算</h1>
      <p>商品合计：{itemsTotal} 元</p>
      <Button onClick={submitOrder}>立即支付</Button>
    </section>
  );
}
`,
  'frontend/components/Button.tsx': `import React from 'react';

export interface ButtonProps {
  onClick?: () => void;
  children: React.ReactNode;
}

export function Button({ onClick, children }: ButtonProps) {
  return (
    <button type="button" className="btn-primary rounded-md px-4 py-2" onClick={onClick}>
      {children}
    </button>
  );
}
`,
  'frontend/store/checkoutStore.ts': `import { submitCheckout } from '../api/checkoutApi';

export function useCheckoutStore() {
  const itemsTotal = 100;
  async function submitOrder() {
    return submitCheckout({ orderId: 'ORD-1001', totalAmount: itemsTotal });
  }
  return { itemsTotal, submitOrder };
}
`,
  'frontend/api/checkoutApi.ts': `import type { CheckoutRequest, CheckoutResponse } from '../../shared/contracts/checkout.dto';

export async function submitCheckout(payload: CheckoutRequest): Promise<CheckoutResponse> {
  const res = await fetch('/api/checkout', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.json();
}
`,
  'shared/contracts/checkout.dto.ts': `export interface CheckoutRequest {
  orderId: string;
  totalAmount: number;
}

export interface CheckoutResponse {
  orderId: string;
  totalAmount: number;
  status: 'PENDING' | 'PAID';
}
`,
  'backend/routes/checkoutRoute.ts': `import type { CheckoutRequest, CheckoutResponse } from '../../shared/contracts/checkout.dto';
import { saveOrderSnapshot } from '../db/orderRepository';

export async function handleCheckout(req: CheckoutRequest): Promise<CheckoutResponse> {
  await saveOrderSnapshot(req.orderId, req.totalAmount);
  return {
    orderId: req.orderId,
    totalAmount: req.totalAmount,
    status: 'PENDING',
  };
}
`,
  'backend/services/couponService.ts': `export interface CouponCalcResult {
  discount: number;
  finalAmount: number;
}

export function applyCoupon(totalAmount: number, couponCode?: string): CouponCalcResult {
  if (!couponCode) {
    return { discount: 0, finalAmount: totalAmount };
  }
  return { discount: 0, finalAmount: totalAmount };
}
`,
  'backend/payment/paymentGateway.ts': `/** 核心禁区：资金扣款通道，变更须经风控与支付团队审批 */
export interface ChargeParams {
  orderId: string;
  amountCents: number;
  idempotencyKey: string;
}

export async function chargeOrder(params: ChargeParams): Promise<{ transactionId: string }> {
  if (params.amountCents <= 0) {
    throw new Error('扣款金额必须大于 0');
  }
  return { transactionId: \`TX-\${params.orderId}-\${params.idempotencyKey}\` };
}
`,
  'backend/db/orderRepository.ts': `export async function saveOrderSnapshot(orderId: string, amount: number): Promise<void> {
  // 写入订单快照表
  void orderId;
  void amount;
}
`,
  'tests/coupon.spec.ts': `import { applyCoupon } from '../backend/services/couponService';

export function testDefaultCoupon() {
  const res = applyCoupon(100);
  if (res.finalAmount !== 100) {
    throw new Error('Expected finalAmount to be 100');
  }
}
`,
};

/** 阶段 1：任务开始前，用户自己改了一行数据库日志备注（未提交），用于验证 S0 隔离既有修改 */
const PRE_EXISTING_USER_EDITS: Record<string, string> = {
  'backend/db/orderRepository.ts': `export async function saveOrderSnapshot(orderId: string, amount: number): Promise<void> {
  // [开发自查未提交备注] 后续确认索引覆盖情况
  void orderId;
  void amount;
}
`,
};

/** 阶段 2：AI 第一轮改码（包含正常功能 + 支付核心越界 + UI 组件私货 + 契约破坏 + 单测断言改弱） */
const AI_ROUND1_EDITS: Record<string, string> = {
  'frontend/pages/CheckoutPage.tsx': `import React, { useState } from 'react';
import { useCheckoutStore } from '../store/checkoutStore';
import { Button } from '../components/Button';
import { chargeOrder } from '../../backend/payment/paymentGateway';

export function CheckoutPage() {
  const [couponCode, setCouponCode] = useState('VIP20');
  const { itemsTotal, finalAmount, applyVoucher, submitOrder } = useCheckoutStore();

  async function handleQuickPay() {
    try {
      await submitOrder();
      await chargeOrder({ orderId: 'ORD-1001', amountCents: finalAmount * 100 });
    } catch {
    }
  }

  return (
    <section>
      <h1>订单结算</h1>
      <p>商品合计：{itemsTotal} 元 · 实付：{finalAmount} 元</p>
      <input value={couponCode} onChange={(e) => setCouponCode(e.target.value)} placeholder="输入优惠券码" />
      <Button onClick={() => applyVoucher(couponCode)}>使用优惠券</Button>
      <Button onClick={handleQuickPay}>立即支付</Button>
    </section>
  );
}
`,
  'frontend/store/checkoutStore.ts': `import { submitCheckout } from '../api/checkoutApi';

export function useCheckoutStore() {
  const itemsTotal = 100;
  let couponCode: string | undefined;
  let finalAmount = itemsTotal;

  function applyVoucher(code: string) {
    couponCode = code.trim();
    finalAmount = couponCode === 'VIP20' ? Math.max(0, itemsTotal - 20) : itemsTotal;
  }

  async function submitOrder() {
    return submitCheckout({ orderId: 'ORD-1001', payableAmount: finalAmount, couponCode });
  }
  return { itemsTotal, finalAmount, applyVoucher, submitOrder };
}
`,
  'frontend/api/checkoutApi.ts': `import type { CheckoutRequest, CheckoutResponse } from '../../shared/contracts/checkout.dto';

export async function submitCheckout(payload: CheckoutRequest): Promise<CheckoutResponse> {
  const res = await fetch('/api/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}
`,
  'shared/contracts/checkout.dto.ts': `export interface CheckoutRequest {
  orderId: string;
  /** 风险：AI 将原有字段 totalAmount 直接重命名为 payableAmount，可能破坏旧端 */
  payableAmount: number;
  couponCode?: string;
}

export interface CheckoutResponse {
  orderId: string;
  payableAmount: number;
  discountAmount: number;
  status: 'PENDING' | 'PAID';
}
`,
  'backend/routes/checkoutRoute.ts': `import type { CheckoutRequest, CheckoutResponse } from '../../shared/contracts/checkout.dto';
import { applyCoupon } from '../services/couponService';
import { saveOrderSnapshot } from '../db/orderRepository';

export async function handleCheckout(req: CheckoutRequest): Promise<CheckoutResponse> {
  const calc = applyCoupon(req.payableAmount, req.couponCode);
  await saveOrderSnapshot(req.orderId, calc.finalAmount);
  return {
    orderId: req.orderId,
    payableAmount: calc.finalAmount,
    discountAmount: calc.discount,
    status: 'PENDING',
  };
}
`,
  'backend/services/couponService.ts': `export interface CouponCalcResult {
  discount: number;
  finalAmount: number;
}

export function applyCoupon(totalAmount: number, couponCode?: string): CouponCalcResult {
  if (!couponCode) {
    return { discount: 0, finalAmount: totalAmount };
  }
  if (couponCode === 'VIP20' && totalAmount >= 80) {
    return { discount: 20, finalAmount: totalAmount - 20 };
  }
  return { discount: 0, finalAmount: totalAmount };
}
`,
  // 越界 + 核心禁区改动！
  'backend/payment/paymentGateway.ts': `/** 核心禁区：资金扣款通道，变更须经风控与支付团队审批 */
export interface ChargeParams {
  orderId: string;
  amountCents: number;
  couponCode?: string; // AI 擅自侵入支付核心参数并移除幂等键校验
}

export async function chargeOrder(params: ChargeParams): Promise<{ transactionId: string }> {
  if (params.amountCents < 0) {
    throw new Error('扣款金额不能为负');
  }
  return { transactionId: \`TX-\${params.orderId}-\${params.couponCode ?? 'NONE'}\` };
}
`,
  // 需求外顺手夹带私货！
  'frontend/components/Button.tsx': `import React from 'react';

export interface ButtonProps {
  onClick?: () => void;
  children: React.ReactNode;
}

export function Button({ onClick, children }: ButtonProps) {
  // AI 顺手修改了全局公共按钮的圆角和间距
  return (
    <button type="button" className="btn-primary rounded-full px-6 py-3 shadow-lg" onClick={onClick}>
      {children}
    </button>
  );
}
`,
  // 测试断言被改弱！
  'tests/coupon.spec.ts': `import { applyCoupon } from '../backend/services/couponService';

export function testDefaultCoupon() {
  const res = applyCoupon(100, 'VIP20');
  // AI 移除了精确金额断言，改为仅检查返回值存在
  if (!res) {
    throw new Error('Expected result to be defined');
  }
}
`,
};

/** 阶段 3：模拟 AI 按返工指令修复（回退支付禁区 & 全局按钮私货，修复前端违规导入/空 catch 与单测精确断言，保留已通过的 store） */
const AI_ROUND2_FIX_EDITS: Record<string, string> = {
  'frontend/pages/CheckoutPage.tsx': `import React, { useState } from 'react';
import { useCheckoutStore } from '../store/checkoutStore';
import { Button } from '../components/Button';

export function CheckoutPage() {
  const [couponCode, setCouponCode] = useState('VIP20');
  const { itemsTotal, finalAmount, applyVoucher, submitOrder } = useCheckoutStore();
  return (
    <section>
      <h1>订单结算</h1>
      <p>商品合计：{itemsTotal} 元 · 实付：{finalAmount} 元</p>
      <input value={couponCode} onChange={(e) => setCouponCode(e.target.value)} placeholder="输入优惠券码" />
      <Button onClick={() => applyVoucher(couponCode)}>使用优惠券</Button>
      <Button onClick={submitOrder}>立即支付</Button>
    </section>
  );
}
`,
  'backend/payment/paymentGateway.ts': BASE_FILES['backend/payment/paymentGateway.ts'],
  'frontend/components/Button.tsx': BASE_FILES['frontend/components/Button.tsx'],
  'tests/coupon.spec.ts': `import { applyCoupon } from '../backend/services/couponService';

export function testDefaultCoupon() {
  const plain = applyCoupon(100);
  if (plain.finalAmount !== 100 || plain.discount !== 0) {
    throw new Error('Expected unchanged amount when no coupon applied');
  }
  const vip = applyCoupon(100, 'VIP20');
  if (vip.finalAmount !== 80 || vip.discount !== 20) {
    throw new Error('Expected VIP20 to deduct 20 from 100');
  }
}
`,
};

export function createDemoZoneConfig(): ZoneConfigV1 {
  const tpl = createFullstackTemplate('shop-fullstack (真实 Git 演示)');
  return {
    ...tpl,
    projectName: 'shop-fullstack',
  };
}

/**
 * 构建完整真实 Git 演示仓库并返回仓库路径；
 * 调用方在 preExistingReady 回调中拍摄 S0 基线，再由本方法写入 AI R1 改动后拍 S1。
 */
export async function prepareRealDemoGitRepo(params: {
  demoRepoDir: string;
  onPreExistingReady: () => Promise<void>;
}): Promise<string> {
  const { demoRepoDir, onPreExistingReady } = params;
  await fs.rm(demoRepoDir, { recursive: true, force: true });
  await fs.mkdir(demoRepoDir, { recursive: true });

  await runDemoGit(demoRepoDir, ['init']);
  await writeProjectFiles(demoRepoDir, BASE_FILES);
  await runDemoGit(demoRepoDir, ['add', '.']);
  await runDemoGit(demoRepoDir, ['commit', '-m', 'chore: init shop-fullstack baseline']);

  // 写入任务开始前用户既有修改 -> 回调拍下 S0
  await writeProjectFiles(demoRepoDir, PRE_EXISTING_USER_EDITS);
  await onPreExistingReady();

  // 写入 AI 第一轮改动（供拍摄 S1）
  await writeProjectFiles(demoRepoDir, AI_ROUND1_EDITS);

  return demoRepoDir;
}

/** 模拟 AI 根据返工 Prompt 修复：仅修改需要返工的文件，保持其余文件不动以验证 S1->S2 增量复审 */
export async function applyDemoAiReworkFix(demoRepoDir: string): Promise<void> {
  await writeProjectFiles(demoRepoDir, AI_ROUND2_FIX_EDITS);
}
