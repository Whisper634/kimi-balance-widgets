/**
 * 卡片渲染自测：不联网、不开浏览器。
 *
 * 做法：把每个 index.html 里的 <script> 抠出来，在一个最小的 DOM/窗口桩里跑，
 * 先渲染 SAMPLE（模拟"没有绑定数据"），再通过 onDataChange 喂一份带派生字段的真实结构，
 * 断言两件事：① 不抛异常 ② 新加的决策行确实渲染出了内容。
 *
 * 用法： node tools/html_render_test.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const ROOT = path.dirname(new URL(import.meta.url).pathname)
const REPO = path.resolve(ROOT, '..')

let fails = 0
function ok(name, cond, extra) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${cond || !extra ? '' : ' :: ' + extra}`)
  if (!cond) fails++
}

function fakeEl() {
  return {
    innerHTML: '', textContent: '', className: '', style: {}, children: [],
    addEventListener() {}, removeEventListener() {}, closest() { return null },
    querySelectorAll() { return [] }, setAttribute() {}, getAttribute() { return null },
  }
}

function runCard(rel, fixture) {
  const html = fs.readFileSync(path.join(REPO, rel), 'utf8')
  const m = html.match(/<script>([\s\S]*?)<\/script>/)
  if (!m) throw new Error('没找到 <script>: ' + rel)

  const els = {}
  const doc = {
    getElementById(id) {
      if (!els[id]) els[id] = fakeEl()
      return els[id]
    },
    querySelectorAll() { return [] },
    addEventListener() {},
  }
  const storage = { getItem() { return null }, setItem() {} }
  const feed = { main: fixture }
  const win = {
    DaimonWidget: {
      data: { main: fixture },
      onDataChange(cb) { cb(feed) },   // 第二遍渲染走派生字段
    },
  }
  const ctx = vm.createContext({ document: doc, window: win, console, Date, Math, Number, String, isNaN, localStorage: storage })
  vm.runInContext(m[1], ctx, { filename: rel })
  return els
}

console.log('[卡片 1] DeepSeek 余额')
let els = runCard('widgets/deepseek-balance/index.html', {
  ok: true, available: true, currency: 'CNY', total: 96.5, granted: 0, toppedUp: 96.5,
  series: [{ date: '10-28', used: 1.2 }, { date: '10-29', used: 0 }],
  charts: {
    '1h': { kind: 'value', unit: 'money', points: [{ label: '17:00', v: 76.3 }, { label: '17:10', v: 76.2 }, { label: '17:20', v: 76.1 }] },
    '14d': { kind: 'usage', unit: 'money', points: [{ label: '10-28', v: 1.2 }, { label: '10-29', v: 0 }] },
  },
  level: 'ok', burnPerDay: 0.21, daysLeft: 459.5, exhaustAt: '2028-01-03T00:00:00+00:00',
  windowDays: 7, samples: 12, hint: '日均 ¥0.21',
  details: [
    { title: '消耗', t: '11-29 18:00', v: '−¥5.72' },
    { title: '充值', t: '11-29 14:00', v: '+¥50.00' },
  ],
})
ok('余额渲染出来了', els.body.innerHTML.includes('96.50'))
ok('DeepSeek 卡渲染使用明细', els.details.innerHTML.includes('最近使用明细') && els.details.innerHTML.includes('11-29 18:00'))
ok('DeepSeek 卡明细显示消耗与充值', els.details.innerHTML.includes('5.72') && els.details.innerHTML.includes('50.00'))
ok('决策行有日均与天数', els.insight.innerHTML.includes('日均') && els.insight.innerHTML.includes('天'))
ok('决策行按级别带 class', els.insight.innerHTML.includes('insight ok'))
ok('左图（最近采样消耗）渲染出来了', els['chart-hour'].innerHTML.includes('<svg'))
ok('右图（近 14 天每日）渲染出来了', els['chart-day'].innerHTML.includes('<svg'))
ok('大字号已生效', fs.readFileSync(path.join(REPO, 'widgets/deepseek-balance/index.html'), 'utf8').includes('font-size: 48px'))

console.log('[卡片 2] Kimi API 余额（告急态）')
els = runCard('widgets/kimi-api-balance/index.html', {
  ok: true, available: true, currency: 'CNY', total: 60.94, cash: 47.97, voucher: 12.97,
  cashPct: 78.7, voucherPct: 21.3,
  series: [{ date: '10-28', used: 0.8 }, { date: '10-29', used: 2.4 }],
  charts: {
    '1h': { kind: 'value', unit: 'money', points: [{ label: '17:00', v: 60.9 }, { label: '17:30', v: 60.8 }] },
    '14d': { kind: 'usage', unit: 'money', points: [{ label: '10-28', v: 0.8 }, { label: '10-29', v: 2.4 }] },
  },
  level: 'alert', burnPerDay: 3.2, daysLeft: 19, exhaustAt: '2026-11-10T00:00:00+00:00',
  windowDays: 7, samples: 9, hint: '余额告急',
})
ok('总额渲染出来了', els.body.innerHTML.includes('60.94'))
ok('告急态渲染 ⚠️', els.insight.innerHTML.includes('⚠️'))
ok('告急态 class 正确', els.insight.innerHTML.includes('insight alert'))
ok('Kimi API 卡也有双图', els['chart-hour'].innerHTML.includes('<svg') && els['chart-day'].innerHTML.includes('<svg'))

console.log('[卡片 3] Kimi 订阅用量（活不过重置）')
els = runCard('widgets/kimi-subscription-usage/index.html', {
  ok: true, active: true, plan: 'Allegretto', totalPct: 42.5, remainingPct: 57.5, codePct: 0,
  resetAt: '2026-11-17T09:10:55Z', subEnd: '2027-07-18T00:00:00Z',
  boostLeft: 25, boostTotal: 200, boostMonthlyUsed: 0,
  series: [{ date: '10-28', used: 3.1 }, { date: '10-29', used: 6.0 }],
  charts: {
    hour: { kind: 'usage', unit: 'pct', points: [{ label: '17:00', v: 0.2 }, { label: '17:30', v: 0.3 }] },
    '14d': { kind: 'usage', unit: 'pct', points: [{ label: '10-28', v: 3.1 }, { label: '10-29', v: 6.0 }] },
  },
  details: [
    { title: 'K2.8 Preview: 无聊宿舍 (5)', t: '11-29 17:32', v: '0.12%' },
    { title: 'Kimi Work - Desktop Work', t: '11-29 17:47', v: '0.03%' },
  ],
  level: 'alert', burnPerDay: 8.5, daysLeft: 4.9, daysToReset: 26,
  exhaustAt: '2026-10-29T00:00:00+00:00', windowDays: 7, samples: 30,
  hint: '撑不到重置；订阅打光后还有加油包 ¥25.00 兜底',
})
ok('用量渲染出来了', els.body.innerHTML.includes('42.5%'))
ok('决策行给出撑不到重置', els.insight.innerHTML.includes('撑不到重置'))
ok('决策行有距重置天数', els.insight.innerHTML.includes('距重置 26'))
ok('加油包余额渲染 ¥25.00', els.body.innerHTML.includes('25.00'))
ok('加油包总额渲染 ¥200.00', els.body.innerHTML.includes('200.00'))
ok('决策行带加油包兜底', els.insight.innerHTML.includes('加油包 ¥25.00'))
ok('订阅卡也有双图', els['chart-hour'].innerHTML.includes('<svg') && els['chart-day'].innerHTML.includes('<svg'))
ok('订阅卡渲染使用明细标题', els.details.innerHTML.includes('最近使用明细'))
ok('订阅卡明细行有标题与百分比', els.details.innerHTML.includes('无聊宿舍') && els.details.innerHTML.includes('0.12%'))
ok('订阅卡明细行有时间', els.details.innerHTML.includes('17:32'))

console.log('[卡片 4] 火山免费额度（价值排序）')
els = runCard('widgets/volc-engine-quota/index.html', {
  ok: true, accountId: 2133281834, updatedAt: 'req',
  totalValueOut: 22.71, totalValueIn: 4.0, remainAll: 1490496, tokensAll: 1500000,
  level: 'ok', burnPerDay: 2281, daysLeft: 653, exhaustAt: '2028-08-01T00:00:00+00:00',
  windowDays: 7, samples: 5, priorityName: 'GLM-5.2',
  hint: '合计剩余价值约 ¥22.71（按输出价） · 先用 GLM-5.2（值 ¥14.00）',
  models: [
    { name: 'glm-5-2', display: 'GLM-5.2', vendor: '智谱AI', opened: true, total: 500000, consumed: 0, remaining: 500000, remainingPct: 100, priceIn: 0.008, priceOut: 0.028, valueOut: 14, valueIn: 4, priority: 1 },
    { name: 'doubao-seed-2-1-turbo', display: 'Doubao-Seed-2.1-turbo', vendor: '字节跳动', opened: true, total: 500000, consumed: 9504, remaining: 490496, remainingPct: 98.1, priceIn: 0.003, priceOut: 0.015, valueOut: 7.36, valueIn: 1.47, priority: 2 },
  ],
})
ok('模型行渲染出来了', els.list.innerHTML.includes('GLM-5.2'))
ok('合计价值出现在摘要', els.summary.textContent.includes('22.71'))
ok('先烧谁有徽标', els.list.innerHTML.includes('先用'))
ok('每行有折算价值', els.list.innerHTML.includes('值 ¥14.00'))
ok('决策行用了后端 hint', els.insight.innerHTML.includes('先用 GLM-5.2'))

console.log('[卡片 5] Kimi 加油包')
els = runCard('widgets/kimi-booster/index.html', {
  ok: true, status: 'STATUS_ACTIVE', currency: 'CNY',
  left: 25, total: 200, used: 175, usedPct: 87.5, monthlyUsed: 0,
  topupLimit: 2975, cycleStart: '2026-10-18T06:54:10Z', cycleEnd: '2026-11-18T06:54:10Z',
  series: [{ date: '10-28', used: 0 }, { date: '10-29', used: 2.5 }],
  charts: {
    hour: { kind: 'usage', unit: 'money', points: [{ label: '17:00', v: 0 }, { label: '17:20', v: 1.2 }, { label: '17:40', v: 0.8 }] },
    '14d': { kind: 'usage', unit: 'money', points: [{ label: '10-28', v: 0 }, { label: '10-29', v: 2.5 }] },
  },
  details: [
    { title: 'Kimi Work - Desktop Work', t: '11-16 17:21', v: '¥0.17' },
    { title: 'Kimi Work - Desktop Work', t: '11-16 17:19', v: '<¥0.01' },
  ],
  level: 'warn', burnPerDay: 2.5, daysLeft: 10, exhaustAt: '2026-11-10T00:00:00+00:00',
  windowDays: 7, samples: 6, hint: '余额 ¥25.00（已用 87.5%）· 日均 ¥2.50 · 还能撑 10 天',
})
ok('加油包余额渲染 ¥25.00', els.body.innerHTML.includes('25.00'))
ok('已用比例渲染 87.5%', els.body.innerHTML.includes('87.5%'))
ok('加油包总额渲染 ¥200.00', els.body.innerHTML.includes('200.00'))
ok('决策行用了后端 hint', els.insight.innerHTML.includes('还能撑 10 天'))
ok('决策行按级别带 class', els.insight.innerHTML.includes('insight warn'))
ok('加油包卡也有双图', els['chart-hour'].innerHTML.includes('<svg') && els['chart-day'].innerHTML.includes('<svg'))
ok('加油包左图标题是最近采样消耗', els['chart-hour-cap'].textContent.indexOf('最近') === 0)
ok('加油包卡渲染使用明细', els.details.innerHTML.includes('最近使用明细') && els.details.innerHTML.includes('¥0.17'))

console.log('')
if (fails) {
  console.log(`失败 ${fails} 项`)
  process.exit(1)
}
console.log('全部通过')
