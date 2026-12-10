import type { EntryRow } from '@/data/types'

export const MODULE = 'calibration'
export const ENTITY = '检定时段'
export const NAME = '检定时段'
export const OPERATION_TERM = '登记时段'
export const FIELDS = [
  '仪器编号',
  '仪器名称',
  '检定日期',
  '检定有效期至',
  '登记编号',
  '检定依据',
  '来源登记编号',
  '负责人',
  '生效版本',
  '附注',
]
export const REQUIRED_FIELDS = ['仪器编号', '检定日期', '检定有效期至']
export const READONLY_FIELDS = ['来源登记编号']
export const STATUS_ORDER = ['草稿', '待确认', '已确认', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  登记时段: '已确认',
  提交确认: '待确认',
  撤回记录: '已撤回',
}

/** 一次检定默认的有效时长（天），迁移旧版单检定日期记录时使用，与跨模块年检规则保持一致。 */
export const DEFAULT_PERIOD_DAYS = 365

export interface CalibrationEvidence {
  /** 真正采用的检定时段记录 */
  period: EntryRow
  /** 时段所属仪器编号 */
  instrumentNo: string
  /** 时段登记编号（即正式签收的检定版本号） */
  periodNo: string
  /** 检定日期（yyyy-mm-dd） */
  validFrom: string
  /** 检定有效期至（yyyy-mm-dd） */
  validUntil: string
  /** 是否由旧工作站单检定日期记录迁移而来 */
  migrated: boolean
}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  if (missing.length) return missing
  if (dayValue(values['检定有效期至']) < dayValue(values['检定日期'])) {
    return ['检定有效期至不能早于检定日期']
  }
  return []
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

/** 把 yyyy-mm-dd 解析成 UTC 零点的毫秒数，避免本地时区把日期挪到前一天。 */
export function dayValue(value: string | undefined | null): number {
  if (!value) return Number.NaN
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value).trim())
  if (!match) return Number.NaN
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

export function formatDay(value: number): string {
  const d = new Date(value)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function addDays(isoDay: string, days: number): string {
  const base = dayValue(isoDay)
  if (Number.isNaN(base)) return ''
  return formatDay(base + days * 24 * 60 * 60 * 1000)
}

/**
 * 判断某台仪器在指定分析日期真正生效的检定时段。
 *
 * 规则：
 * - 只认「已确认」的时段，草稿/待确认（暂未生效的新检定）一律不参与；
 * - 仪器编号必须完全一致，不能让另一台设备的检定期取代本设备；
 * - 分析日期落在 [检定日期, 检定有效期至] 闭区间内才算覆盖；
 * - 同一仪器同时存在两段覆盖依据（换版重叠期）时，取检定日期最新的一笔，
 *   日期相同再以登记 id 最大（后签收）者为准，结果稳定可复现。
 */
export function resolveCalibrationEvidence(
  periods: EntryRow[],
  instrumentNo: string,
  analysisDate: string,
): CalibrationEvidence | null {
  const target = dayValue(analysisDate)
  if (!instrumentNo?.trim() || Number.isNaN(target)) return null
  const key = instrumentNo.trim()
  const covering = periods.filter((row) => {
    if (String(row['仪器编号'] ?? '').trim() !== key) return false
    if (String(row.status ?? '') !== '已确认') return false
    const from = dayValue(String(row['检定日期'] ?? ''))
    const until = dayValue(String(row['检定有效期至'] ?? ''))
    if (Number.isNaN(from) || Number.isNaN(until)) return false
    return target >= from && target <= until
  })
  if (!covering.length) return null
  covering.sort((a, b) => {
    const byFrom = dayValue(String(b['检定日期'] ?? '')) - dayValue(String(a['检定日期'] ?? ''))
    if (byFrom !== 0) return byFrom
    return Number(b.id) - Number(a.id)
  })
  const period = covering[0]
  return {
    period,
    instrumentNo: key,
    periodNo: String(period['登记编号'] ?? ''),
    validFrom: String(period['检定日期'] ?? ''),
    validUntil: String(period['检定有效期至'] ?? ''),
    migrated: Boolean(period['来源登记编号']),
  }
}

/** 某台仪器在「今天」是否有有效检定依据。 */
export function hasActiveCalibration(periods: EntryRow[], instrumentNo: string, today: string): boolean {
  return resolveCalibrationEvidence(periods, instrumentNo, today) !== null
}
