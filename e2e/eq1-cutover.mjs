/* E2E：EQ-1 换版期间双时段、分析确认门禁、迁移重试不重复确认、交接边界 */
import { connectPage, launchChromium } from './cdp.mjs'

const BASE = process.env.APP_BASE || 'http://127.0.0.1:4173'
const OUT = new URL('./out/', import.meta.url)

function seedEq1Store() {
  const key = 'lab-analysis-desk:entries'
  const data = {
    // 旧工作站录入：EQ-1 旧检定 + EQ-2 尚未核定
    instrument: [
      { id: 1, status: '已确认', pending: false, abnormal: false, 仪器编号: 'EQ-1', 仪器名称: '气相色谱仪', 检定日期: '2025-06-01', 登记编号: 'INST-EQ1', 负责人: '仪器员', 生效版本: '旧版', 附注: '旧工作站录入' },
      { id: 2, status: '待确认', pending: true, abnormal: true, 仪器编号: 'EQ-2', 仪器名称: '液相色谱仪', 检定日期: '2026-09-02', 登记编号: 'INST-EQ2', 负责人: '仪器员', 生效版本: '旧版', 附注: '别台设备未核定' },
    ],
    // 换版期间仪器员补录 EQ-1 新检定时段，尚未签收
    calibration: [
      { id: 1, status: '待确认', pending: true, abnormal: false, 仪器编号: 'EQ-1', 仪器名称: '气相色谱仪', 检定日期: '2026-06-01', 检定有效期至: '2027-05-31', 登记编号: 'CAL-NEW', 检定依据: 'EQ-1 新检定证书（暂未签收）', 来源登记编号: '', 负责人: '仪器员', 生效版本: 'v2', 附注: '' },
    ],
    analysis: [
      { id: 1, status: '草稿', pending: true, abnormal: false, 样品编号: 'S-HIST', 检测值: '1.10', 方法编号: 'M-01', 仪器编号: 'EQ-1', 分析日期: '2025-08-10', 检定依据: '', 检定期快照: '', 登记编号: 'ANAL-HIST', 负责人: '实验员', 生效版本: '', 附注: '旧工作台分析，按原时段复核' },
      { id: 2, status: '草稿', pending: true, abnormal: false, 样品编号: 'S-FUTURE', 检测值: '2.20', 方法编号: 'M-01', 仪器编号: 'EQ-1', 分析日期: '2026-12-10', 检定依据: '', 检定期快照: '', 登记编号: 'ANAL-FUTURE', 负责人: '实验员', 生效版本: '', 附注: '新分析，新检定尚未签收' },
      { id: 3, status: '草稿', pending: true, abnormal: false, 样品编号: 'S-EQ2', 检测值: '3.30', 方法编号: 'M-02', 仪器编号: 'EQ-2', 分析日期: '2026-12-10', 检定依据: '', 检定期快照: '', 登记编号: 'ANAL-EQ2', 负责人: '实验员', 生效版本: '', 附注: '别台设备未核定' },
    ],
  }
  window.localStorage.setItem(key, JSON.stringify(data))
}

const assert = (cond, msg) => {
  if (!cond) {
    console.error(`✗ ${msg}`)
    process.exitCode = 1
  } else {
    console.log(`✓ ${msg}`)
  }
}

const clickAction = (id, action) => `document.querySelector('[data-testid="action-${id}-${action}"]').click()`
const readStore = () => 'JSON.parse(window.localStorage.getItem("lab-analysis-desk:entries"))'
const wait = (ms) => `new Promise((r) => setTimeout(r, ${ms}))`

const browser = launchChromium({ width: 390, height: 844 })
try {
  const page = await connectPage(browser.port, { width: 390, height: 844 })
  await page.navigate(BASE)
  await page.evaluate(`(${seedEq1Store.toString()})()`)

  // 打开仪器台账：旧工作站记录自动迁移，与人工补录的新时段并存
  await page.navigate(`${BASE}/instrument`)
  await page.evaluate(wait(700))
  const migration = await page.evaluate(`(() => {
    const store = ${readStore()}
    return {
      periods: (store.calibration || []).map((r) => ({ no: r['登记编号'], src: r['来源登记编号'], status: r.status, inst: r['仪器编号'], from: r['检定日期'], until: r['检定有效期至'] })),
      panelCount: document.querySelectorAll('[data-testid^="cal-row-"]').length,
      legacyKept: store.instrument.length,
    }
  })()`)
  console.log('迁移后时段：', JSON.stringify(migration.periods))
  const oldPeriod = migration.periods.find((r) => r.src === 'INST-EQ1')
  const eq2Period = migration.periods.find((r) => r.src === 'INST-EQ2')
  assert(oldPeriod && oldPeriod.status === '已确认' && oldPeriod.inst === 'EQ-1', 'EQ-1 旧工作站记录迁移为已确认旧时段')
  assert(eq2Period && eq2Period.status === '待确认', 'EQ-2 未核定记录迁移后仍为待确认，不能作依据')
  assert(migration.periods.some((r) => r.no === 'CAL-NEW' && r.status === '待确认'), '仪器员补录的新时段保留且暂未生效')
  assert(migration.legacyKept === 2, '旧工作站仪器登记原样保留')
  const OLD_PERIOD_NO = oldPeriod.no

  // 分析记录页面：核对实时依据展示
  await page.navigate(`${BASE}/analysis`)
  await page.evaluate(wait(600))
  const liveLabels = await page.evaluate(`[...document.querySelectorAll('[data-testid^="evidence-row-"]')].map((tr) => ({
    reg: tr.children[0].textContent,
    snapshot: tr.querySelector('[data-testid="snapshot-basis"]').textContent,
    live: tr.querySelector('[data-testid="live-basis"]').textContent,
  }))`)
  console.log('分析依据面板：', JSON.stringify(liveLabels, null, 2))
  const hist = liveLabels.find((r) => r.reg === 'ANAL-HIST')
  const future = liveLabels.find((r) => r.reg === 'ANAL-FUTURE')
  assert(hist.live.includes(OLD_PERIOD_NO), `2025 年的原分析实时核对到旧时段 ${OLD_PERIOD_NO}`)
  assert(future.live.includes('无已确认'), '2026 年新分析在新检定签收前无有效依据')

  // 旧分析正式确认 -> 快照迁移生成的旧时段
  await page.evaluate(`${clickAction(1, '提交分析')}; ${wait(500)}`)
  let store = await page.evaluate(readStore())
  const confirmedHist = store.analysis.find((r) => r.id === 1)
  assert(confirmedHist.status === '已确认' && confirmedHist['检定依据'] === OLD_PERIOD_NO, `旧分析按原时段 ${OLD_PERIOD_NO} 正式确认`)
  assert(confirmedHist['检定期快照'].includes('2025-06-01') && confirmedHist['检定期快照'].includes(OLD_PERIOD_NO), '快照记录真正采用的检定期与登记号')

  // 迁移重试后重复确认不重复生成、不改写快照
  await page.navigate(`${BASE}/instrument`)
  await page.evaluate(wait(500))
  await page.evaluate(`document.querySelector('[data-testid="run-migration"]').click(); ${wait(400)}`)
  const periodCount = (await page.evaluate(readStore())).calibration.length
  assert(periodCount === 3, `迁移重试不重复生成时段（仍为 ${periodCount} 段：2 段迁移 + 1 段补录）`)
  await page.navigate(`${BASE}/analysis`)
  await page.evaluate(wait(500))
  await page.evaluate(`${clickAction(1, '提交分析')}; ${wait(500)}`)
  store = await page.evaluate(readStore())
  const reconfirmed = store.analysis.find((r) => r.id === 1)
  assert(reconfirmed['检定依据'] === OLD_PERIOD_NO && reconfirmed['检定期快照'] === confirmedHist['检定期快照'], '上一轮已完成的确认在迁移重试后不重复生成、不改写')

  // 新分析在新检定未签收时不能确认
  const blocked = await page.evaluate(`(async () => {
    document.querySelector('[data-testid="action-2-提交分析"]').click()
    await new Promise((r) => setTimeout(r, 500))
    return { error: document.querySelector('.error-text')?.textContent, store: ${readStore()} }
  })()`)
  const futureRow = blocked.store.analysis.find((r) => r.id === 2)
  assert(futureRow.status === '草稿' && !futureRow['检定依据'], '暂未生效的新检定不能用来确认新分析')
  assert(blocked.error.includes('检定时段'), `页面提示缺检定依据：${blocked.error}`)

  // EQ-2 未核定档案始终不能确认
  const blockedEq2 = await page.evaluate(`(async () => {
    document.querySelector('[data-testid="action-3-提交分析"]').click()
    await new Promise((r) => setTimeout(r, 500))
    return { error: document.querySelector('.error-text')?.textContent, store: ${readStore()} }
  })()`)
  assert(blockedEq2.store.analysis.find((r) => r.id === 3).status === '草稿', '别台设备未核定档案不可以进已确认')

  // 新检定签收后，准备启动的新分析按新生效时段确认
  await page.navigate(`${BASE}/calibration`)
  await page.evaluate(wait(500))
  const calRows = await page.evaluate(`[...document.querySelectorAll('[data-testid^="row-"]')].map((tr) => ({
    id: tr.getAttribute('data-testid'), no: tr.children[4]?.textContent, status: tr.children[tr.children.length - 2]?.textContent,
  }))`)
  console.log('检定时段页行：', JSON.stringify(calRows))
  await page.evaluate(`${clickAction(1, '登记时段')}; ${wait(500)}`)
  store = await page.evaluate(readStore())
  assert(store.calibration.find((r) => r['登记编号'] === 'CAL-NEW').status === '已确认', '新检定时段正式签收')

  await page.navigate(`${BASE}/analysis`)
  await page.evaluate(wait(500))
  await page.evaluate(`${clickAction(2, '提交分析')}; ${wait(500)}`)
  store = await page.evaluate(readStore())
  const confirmedFuture = store.analysis.find((r) => r.id === 2)
  assert(confirmedFuture.status === '已确认' && confirmedFuture['检定依据'] === 'CAL-NEW', '签收后启动的新分析依据真正生效的 CAL-NEW')
  assert(store.analysis.find((r) => r.id === 1)['检定依据'] === OLD_PERIOD_NO, '换版不替换已完成分析的历史判断')

  // 签发排班交接：已确认且带依据的可接手；无依据/待确认留在原待办
  const finalStore = await page.evaluate(readStore())
  const readyIds = finalStore.analysis
    .filter((r) => r.status === '已确认' && String(r['检定依据'] || '').trim() !== '')
    .map((r) => r['登记编号'])
  const blockedIds = finalStore.analysis
    .filter((r) => !(r.status === '已确认' && String(r['检定依据'] || '').trim() !== ''))
    .map((r) => r['登记编号'])
  console.log('可接手：', readyIds, '留原待办：', blockedIds)
  assert(readyIds.includes('ANAL-HIST') && readyIds.includes('ANAL-FUTURE'), '已确认分析可由签发排班接手')
  assert(blockedIds.includes('ANAL-EQ2'), '别台设备未核档案始终留在原待办，进不了已确认')

  // 两种办理选择：同一份已具资格的分析，可先正式确认，也可延后等整批移交
  const twoChoices = await page.evaluate(`(async () => {
    const key = 'lab-analysis-desk:entries'
    const store = JSON.parse(window.localStorage.getItem(key))
    store.analysis.push({ id: 4, status: '草稿', pending: true, abnormal: false, 样品编号: 'S-WAIT', 检测值: '5.5', 方法编号: 'M-01', 仪器编号: 'EQ-1', 分析日期: '2025-09-01', 检定依据: '', 检定期快照: '', 登记编号: 'ANAL-WAIT', 负责人: '实验员', 生效版本: '', 附注: '' })
    window.localStorage.setItem(key, JSON.stringify(store))
    return true
  })()`)
  assert(twoChoices, '追加一份已具资格、待选择办理方式的分析')
  await page.navigate(`${BASE}/analysis`)
  await page.evaluate(wait(500))
  const deferred = await page.evaluate(`(async () => {
    document.querySelector('[data-testid="action-4-延后确认"]').click()
    await new Promise((r) => setTimeout(r, 400))
    const s = ${readStore()}
    const row = s.analysis.find((r) => r.id === 4)
    return { status: row.status, pending: row.pending, basis: row['检定依据'] }
  })()`)
  assert(deferred.status === '待确认' && deferred.pending && !deferred.basis, '选择延后确认：留在原待办，不生成检定快照')

  // 同一条再走正式确认：整批移交完成后可接手
  await page.evaluate(`${clickAction(4, '提交分析')}; ${wait(400)}`)
  const later = await page.evaluate(readStore())
  const laterRow = later.analysis.find((r) => r.id === 4)
  assert(laterRow.status === '已确认' && laterRow['检定依据'], '整批移交后正式确认，进入可交接队列')
  assert(later.analysis.find((r) => r.id === 3).status === '草稿', '另台设备未核档案依旧不可进已确认')

  await page.screenshot(new URL('./03-analysis-evidence.png', OUT).pathname)
  page.close()
} finally {
  await browser.close()
}
