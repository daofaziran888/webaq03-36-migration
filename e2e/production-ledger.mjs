/* E2E：生产台账 272 条仪器登记，390×844 Chromium 下的滚动与恢复办理 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { connectPage, launchChromium } from './cdp.mjs'

const BASE = process.env.APP_BASE || 'http://127.0.0.1:4173'
const OUT = new URL('./out/', import.meta.url).pathname
mkdirSync(OUT, { recursive: true })

function seedProductionStore() {
  const key = 'lab-analysis-desk:entries'
  const instruments = Array.from({ length: 272 }, (_, i) => {
    const id = i + 1
    const no = `INST-${String(id).padStart(4, '0')}`
    return {
      id,
      status: '已确认',
      pending: false,
      abnormal: false,
      仪器编号: no,
      仪器名称: `生产仪器${id}`,
      检定日期: `2026-${String((i % 12) + 1).padStart(2, '0')}-15`,
      登记编号: no,
      负责人: `仪器员${(i % 8) + 1}`,
      生效版本: '旧版单检定日期',
      附注: '旧工作站录入',
    }
  })
  const data = { instrument: instruments, calibration: [], analysis: [] }
  window.localStorage.setItem(key, JSON.stringify(data))
  return instruments.length
}

const assert = (cond, msg) => {
  if (!cond) {
    console.error(`✗ ${msg}`)
    process.exitCode = 1
  } else {
    console.log(`✓ ${msg}`)
  }
}

const browser = launchChromium({ width: 390, height: 844 })
try {
  const page = await connectPage(browser.port, { width: 390, height: 844 })
  await page.navigate(BASE)
  const count = await page.evaluate(`(${seedProductionStore.toString()})()`)
  assert(count === 272, `已播种 ${count} 条生产仪器登记`)

  await page.navigate(`${BASE}/instrument`)
  await new Promise((r) => setTimeout(r, 800))

  const metrics = await page.evaluate(`(() => {
    const rows = [...document.querySelectorAll('[data-testid^="row-"]')]
    const btn = document.querySelector('[data-testid="open-create"]')
    const rect = btn.getBoundingClientRect()
    return {
      rowCount: rows.length,
      lastRowTestid: rows.at(-1)?.getAttribute('data-testid'),
      docScrollHeight: document.documentElement.scrollHeight,
      bodyScrollHeight: document.body.scrollHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      buttonTop: rect.top + window.scrollY,
      buttonRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
    }
  })()`)
  console.log('页面度量：', JSON.stringify(metrics, null, 2))
  assert(metrics.innerWidth === 390 && metrics.innerHeight === 844, '视口为 390 × 844')
  assert(metrics.rowCount === 272, `台账渲染全部 272 条（实际 ${metrics.rowCount}）`)
  assert(metrics.lastRowTestid === 'row-272', '最后一笔登记为 row-272')
  assert(metrics.buttonTop <= 1200, `登记仪器按钮距页面顶部 ${Math.round(metrics.buttonTop)}px ≤ 1200px`)

  await page.evaluate('window.scrollTo(0, 0)')
  // 最后一笔登记需要滚动约 42804px 才出现（长列表本身的底部；其下还有迁移面板）
  const lastVisible = await page.evaluate(`(() => {
    const last = document.querySelector('[data-testid="row-272"]')
    last.scrollIntoView({ block: 'center' })
    return new Promise((resolve) => setTimeout(() => {
      const rect = last.getBoundingClientRect()
      resolve({
        scrollY: Math.round(window.scrollY),
        rectTop: Math.round(rect.top),
        inView: rect.bottom > 0 && rect.top < window.innerHeight,
      })
    }, 500))
  })()`)
  console.log('滚至最后一笔登记：', JSON.stringify(lastVisible))
  assert(lastVisible.inView, '滚动到长列表底部后最后一笔登记可见')
  assert(lastVisible.scrollY > 40000 && lastVisible.scrollY < 44000,
    `最后一笔登记出现在滚动 ${lastVisible.scrollY}px 处（设计预期约 42804px）`)
  await page.screenshot(join(OUT, '01-instrument-272-bottom.png'))

  await page.evaluate('window.scrollTo(0, 0)')
  const migrated = await page.evaluate(`(() => {
    const raw = JSON.parse(window.localStorage.getItem('lab-analysis-desk:entries'))
    const before = (raw.calibration || []).length
    document.querySelector('[data-testid="run-migration"]').click()
    return new Promise((resolve) => setTimeout(() => {
      const after = JSON.parse(window.localStorage.getItem('lab-analysis-desk:entries'))
      const calRows = [...document.querySelectorAll('[data-testid^="cal-row-"]')]
      resolve({
        before,
        after: (after.calibration || []).length,
        panelRows: calRows.length,
        hint: document.querySelector('[data-testid="migration-hint"]')?.textContent,
        firstSourceNo: after.calibration?.find((r) => r['来源登记编号'])?.['来源登记编号'],
        legacyKept: (after.instrument || []).length,
      })
    }, 600))
  })()`)
  console.log('迁移结果：', JSON.stringify(migrated))
  assert(migrated.before === 272, '页面加载即自动完成存量迁移（旧工作站数据不丢）')
  assert(migrated.after === 272, `按存量登记编号恢复出 ${migrated.after} 段检定时段`)
  assert(migrated.legacyKept === 272, '旧工作站 272 条仪器登记原样保留')
  assert(migrated.firstSourceNo === 'INST-0001', '首段时段可回溯到存量登记编号 INST-0001')

  const rerun = await page.evaluate(`(() => {
    document.querySelector('[data-testid="run-migration"]').click()
    return new Promise((resolve) => setTimeout(() => {
      const after = JSON.parse(window.localStorage.getItem('lab-analysis-desk:entries'))
      resolve((after.calibration || []).length)
    }, 400))
  })()`)
  assert(rerun === 272, `迁移重试幂等，时段仍为 ${rerun} 段，不重复生成`)

  const evidence = await page.evaluate(`(() => {
    const cal = JSON.parse(window.localStorage.getItem('lab-analysis-desk:entries')).calibration
    const target = cal.find((r) => r['来源登记编号'] === 'INST-0100')
    return { 登记编号: target['登记编号'], 仪器编号: target['仪器编号'], 检定日期: target['检定日期'], 检定有效期至: target['检定有效期至'], 状态: target.status }
  })()`)
  console.log('INST-0100 真正采用的检定期：', JSON.stringify(evidence))
  assert(evidence['仪器编号'] === 'INST-0100' && evidence['状态'] === '已确认', '可核实真正采用的检定期且仪器编号未被他机取代')
  await page.screenshot(join(OUT, '02-instrument-migrated.png'))

  page.close()
} finally {
  await browser.close()
}
