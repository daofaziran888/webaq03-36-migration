import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { DEFAULT_PERIOD_DAYS, addDays, resolveCalibrationEvidence } from '@/domain/calibration'
import { CONFIRM_ACTION as ANALYSIS_CONFIRM_ACTION } from '@/domain/analysis'
import { domainFor } from '@/domain'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  if (key === 'instrument') {
    attachInstrumentPeriod(entry)
  }
  return { ok: true, message: `${meta.entity}已登记` }
}

/**
 * 新登记仪器时同步挂一段草稿态检定时段，仪器员补录的新检定未签收前不会生效，
 * 也就不能替换旧分析已经采用的检定判断。
 */
function attachInstrumentPeriod(instrument: EntryRow): void {
  const periods = listRows('calibration')
  const periodId = Math.max(0, ...periods.map((row) => Number(row.id) || 0)) + 1
  const calDate = String(instrument['检定日期'] ?? '')
  const sourceNo = String(instrument['登记编号'] ?? '')
  const period: EntryRow = {
    id: periodId,
    status: '草稿',
    pending: true,
    abnormal: false,
    仪器编号: String(instrument['仪器编号'] ?? ''),
    仪器名称: String(instrument['仪器名称'] ?? ''),
    检定日期: calDate,
    检定有效期至: addDays(calDate, DEFAULT_PERIOD_DAYS),
    登记编号: `CAL-${String(periodId).padStart(4, '0')}`,
    检定依据: `检定证书（随仪器登记 ${sourceNo} 建立，待签收）`,
    来源登记编号: '',
    负责人: String(instrument['负责人'] ?? ''),
    生效版本: '',
    附注: `仪器登记 ${sourceNo} 新建时挂起的待办时段`,
  }
  saveRows('calibration', [...periods, period])
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }

  // 分析正式确认必须挂得到当日真正生效的检定依据；无有效依据的结果不能当作已确认。
  // 已经带快照的确认结果保持原判断，迁移重试或新检定换版都不会改写历史。
  if (key === 'analysis' && action === ANALYSIS_CONFIRM_ACTION) {
    const current = rows[index]
    const existingBasis = String(current['检定依据'] ?? '').trim()
    if (!existingBasis) {
      const instrumentNo = String(current['仪器编号'] ?? '').trim()
      const analysisDate = String(current['分析日期'] ?? '').trim()
      if (!instrumentNo || !analysisDate) {
        return { ok: false, message: '分析记录缺少仪器编号或分析日期，无法核对检定依据，不能正式确认' }
      }
      const evidence = resolveCalibrationEvidence(listRows('calibration'), instrumentNo, analysisDate)
      if (!evidence) {
        return {
          ok: false,
          message: `仪器 ${instrumentNo} 在 ${analysisDate} 没有已确认且在有效期内的检定时段，暂未生效的新检定不能作为依据，分析不能正式确认`,
        }
      }
      const stamped: EntryRow = {
        ...current,
        检定依据: evidence.periodNo,
        检定期快照: `${evidence.validFrom} 至 ${evidence.validUntil}（${evidence.periodNo}）`,
      }
      rows[index] = stamped
    }
  }

  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
