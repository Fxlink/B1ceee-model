/**
 * live_ledger.js —— 小冰实盘「四个人的资金账本」
 *
 * 为什么要这个东西：
 *   旧实现每条记录都按 initial=100000 算股数，等于每天给每个人回满 10 万；
 *   而且同一天同一个人出几只票就各自按比例下单，没有现金池，总仓位能超过本金。
 *   真人不是这样：买要扣钱、卖要回钱，亏了本金就少，明天只能拿剩下的钱做。
 *
 * 账本口径：
 *   - 每人起始 10 万，跨日滚动，不再重置；
 *   - 买入：现金 -（成交额 + 买入费用）；卖出：现金 +（成交额 - 卖出费用）；
 *   - 手续费：佣金万 2.5（最低 5 元）+ 过户费 0.001%（双边）+ 印花税 0.05%（仅卖出）；
 *   - 权益 = 现金 + 持仓市值（市值由调用方按最新价算）；
 *   - 卖出结算后 realized 记「已实现净盈亏」（已经扣掉双边费用）。
 *
 * 落盘：data/live/auto-track/ledger.json（tmp + rename，避免写坏）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ACCOUNTS = ['xiaobing', 'zhuangzhu', 'zqnvwang', 'lxs'];
const INITIAL = 100000;
const FEE_DEFAULT = {
  commissionRate: 0.00025,   // 佣金万 2.5
  commissionMin: 5,          // 最低 5 元
  stampRate: 0.0005,         // 印花税，仅卖出
  transferRate: 0.00001      // 过户费，双边
};

function round2(x) { return Math.round(x * 100) / 100; }
function round4(x) { return Math.round(x * 10000) / 10000; }

/** 当天日期 YYYYMMDD（服务器本地时区） */
function ymd(d) {
  const x = d || new Date();
  const z = n => (n < 10 ? '0' : '') + n;
  return '' + x.getFullYear() + z(x.getMonth() + 1) + z(x.getDate());
}

function ledgerPath(root) {
  return path.join(root, 'data', 'live', 'auto-track', 'ledger.json');
}

function freshAccount() {
  return {
    initial: INITIAL, cash: INITIAL, realized: 0, fees: 0,
    closed: 0, wins: 0, positions: [], updatedAt: null
  };
}

function freshLedger(startDate) {
  const acc = {};
  ACCOUNTS.forEach(k => { acc[k] = freshAccount(); });
  return {
    version: 2, startDate: startDate || null, initial: INITIAL,
    feeModel: Object.assign({}, FEE_DEFAULT),
    accounts: acc, updatedAt: null
  };
}

function load(root) {
  const p = ledgerPath(root);
  let led = null;
  try { led = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { led = null; }
  if (!led || !led.accounts) return freshLedger(null);
  led.feeModel = Object.assign({}, FEE_DEFAULT, led.feeModel || {});
  ACCOUNTS.forEach(k => {
    const a = led.accounts[k] || (led.accounts[k] = freshAccount());
    a.initial = Number(a.initial || led.initial || INITIAL);
    a.cash = a.cash == null ? a.initial : Number(a.cash);
    a.realized = Number(a.realized || 0);
    a.fees = Number(a.fees || 0);
    a.closed = Number(a.closed || 0);
    a.wins = Number(a.wins || 0);
    a.positions = Array.isArray(a.positions) ? a.positions : [];
  });
  return led;
}

function save(root, led) {
  const p = ledgerPath(root);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  led.updatedAt = new Date().toISOString();
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(led, null, 1), 'utf8');
  fs.renameSync(tmp, p);
  return led;
}

/** 单边费用：amount 为成交额，side = 'buy' | 'sell' */
function feeOf(amount, side, model) {
  const m = Object.assign({}, FEE_DEFAULT, model || {});
  const amt = Math.abs(Number(amount) || 0);
  const commission = Math.max(Number(m.commissionMin) || 0, amt * (Number(m.commissionRate) || 0));
  const transfer = amt * (Number(m.transferRate) || 0);
  const stamp = side === 'sell' ? amt * (Number(m.stampRate) || 0) : 0;
  return {
    commission: round2(commission),
    transfer: round2(transfer),
    stamp: round2(stamp),
    total: round2(commission + transfer + stamp)
  };
}

/** 现金能买几手（100 股一手），含买入费用；不够 1 手返回 0 */
function affordableQty(cash, price, model) {
  const px = Number(price);
  if (!(px > 0) || !(cash > 0)) return 0;
  const hands = Math.floor(Number(cash) / (px * 100));
  for (let h = hands; h >= 1; h--) {
    const qty = h * 100;
    const amount = qty * px;
    const fee = feeOf(amount, 'buy', model).total;
    if (amount + fee <= Number(cash) + 1e-6) return qty;
  }
  return 0;
}

/** 按预算（含费用）算股数，取整到手 */
function qtyForBudget(budget, price, model) {
  const px = Number(price);
  if (!(px > 0) || !(budget > 0)) return 0;
  let h = Math.floor(Number(budget) / (px * 100));
  for (; h >= 1; h--) {
    const qty = h * 100;
    const amount = qty * px;
    const fee = feeOf(amount, 'buy', model).total;
    if (amount + fee <= Number(budget) + 1e-6) return qty;
  }
  return 0;
}

/** 买入：扣现金、扣费用，返回落账后的持仓对象 */
function openPosition(led, key, pos) {
  const a = led.accounts[key];
  if (!a) throw new Error('unknown account ' + key);
  const qty = Number(pos.qty) || 0;
  const px = Number(pos.buyPrice) || 0;
  const amount = round2(qty * px);
  const fee = feeOf(amount, 'buy', led.feeModel).total;
  if (amount + fee > a.cash + 1e-6) return { ok: false, reason: 'cash' };
  a.cash = round2(a.cash - amount - fee);
  a.fees = round2(a.fees + fee);
  const p = Object.assign({}, pos, {
    qty: qty, buyPrice: px, amount: amount, buyFee: fee,
    buyDayLow: pos.buyDayLow != null ? pos.buyDayLow : px
  });
  a.positions.push(p);
  a.updatedAt = new Date().toISOString();
  return { ok: true, position: p, fee: fee, amount: amount };
}

/** 卖出：回现金、扣费用、记已实现净盈亏
 *
 *  T+1 硬门槛（A 股散户实情，2026-12-12 用户拍板）：
 *    今天买入的股票今天一律卖不掉，最早下一个交易日才能卖。
 *    这是账本层的硬约束，任何战法的卖点（含 4% 止损）都不能豁免，
 *    调用方漏判也卖不出去。opts.date 用于回放/补结算指定「卖出日」，
 *    opts.allowSameDay 只在历史的 T+0 对账场景才允许打开。
 */
function closePosition(led, key, id, px, reason, opts) {
  const a = led.accounts[key];
  if (!a) return null;
  const i = a.positions.findIndex(p => p.id === id);
  if (i < 0) return null;
  const p = a.positions[i];
  const sellDate = String((opts && opts.date) || ymd());
  if (p.buyDate && String(p.buyDate) >= sellDate && !(opts && opts.allowSameDay)) {
    return {
      blocked: 't1', position: p, closePrice: null,
      reason: 'T+1：' + String(p.buyDate) + ' 买入，最早次一交易日才能卖出'
    };
  }
  const price = Number(px);
  const amount = round2(p.qty * price);
  const fee = feeOf(amount, 'sell', led.feeModel).total;
  const gross = round2((price - p.buyPrice) * p.qty);
  const net = round2(gross - (Number(p.buyFee) || 0) - fee);
  a.cash = round2(a.cash + amount - fee);
  a.fees = round2(a.fees + fee);
  a.realized = round2(a.realized + net);
  a.closed = (a.closed || 0) + 1;
  if (net > 0) a.wins = (a.wins || 0) + 1;
  a.positions.splice(i, 1);
  a.updatedAt = new Date().toISOString();
  return {
    position: p, closePrice: price, amount: amount, sellFee: fee,
    grossPnl: gross, netPnl: net,
    pnlPct: p.buyPrice ? round2((price / p.buyPrice - 1) * 100) : null,
    netPct: p.buyPrice && p.qty ? round2(net / (p.buyPrice * p.qty) * 100) : null,
    reason: reason || ''
  };
}

/** 账户权益（现金 + 持仓按传入价格估值）；priceOf(code) → 最新价或 null（null 时按成本估） */
function equityOf(account, priceOf) {
  let mv = 0;
  (account.positions || []).forEach(p => {
    const q = priceOf ? Number(priceOf(p.code)) : NaN;
    const px = q > 0 ? q : Number(p.buyPrice) || 0;
    mv += px * Number(p.qty || 0);
  });
  return {
    cash: round2(account.cash),
    marketValue: round2(mv),
    equity: round2(account.cash + mv),
    realized: round2(account.realized),
    fees: round2(account.fees),
    open: (account.positions || []).length
  };
}

module.exports = {
  ACCOUNTS, INITIAL, FEE_DEFAULT,
  load, save, freshLedger, freshAccount, feeOf, ymd, ledgerPath,
  affordableQty, qtyForBudget, openPosition, closePosition, equityOf
};
