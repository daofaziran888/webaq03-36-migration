import { DEFAULT_PERIOD_DAYS, addDays } from '@/domain/calibration'
import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'lab-analysis-desk:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * 旧版仪器台账每条记录只有一个「检定日期」。迁移时按存量登记编号 1:1 派生
 * 检定时段（检定日期 + 一年有效期），键里同时带仪器编号与检定日期，
 * 保证同一台设备的时段不会被另一台设备取代，重试也不会重复生成。
 */
function migrationKey(sourceNo: string, instrumentNo: string, calDate: string): string {
  return `${sourceNo}__${instrumentNo}__${calDate}`
}

/**
 * 把旧工作站的仪器登记迁移成可查多次有效时段的检定时段记录。
 * 纯增量、可重入：只新增缺失的时段，绝不动旧仪器登记，也不覆盖已有人工补录。
 */
export function migrateLegacyCalibrations(
  instruments: EntryRow[],
  periods: EntryRow[],
): EntryRow[] {
  const claimed = new Set(
    periods
      .filter((row) => String(row['来源登记编号'] ?? '').trim() !== '')
      .map((row) =>
        migrationKey(
          String(row['来源登记编号']),
          String(row['仪器编号'] ?? ''),
          String(row['检定日期'] ?? ''),
        ),
      ),
  )
  const next = [...periods]
  let periodId = next.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0)

  for (const instrument of instruments) {
    const sourceNo = String(instrument['登记编号'] ?? '').trim()
    const instrumentNo = String(instrument['仪器编号'] ?? '').trim()
    const calDate = String(instrument['检定日期'] ?? '').trim()
    if (!sourceNo || !instrumentNo || !calDate) continue
    const key = migrationKey(sourceNo, instrumentNo, calDate)
    if (claimed.has(key)) continue
    claimed.add(key)
    periodId += 1
    next.push({
      id: periodId,
      // 迁移时段先继承旧记录的办理状态：旧记录未核定，时段就不能算正式签收。
      status: instrument.status,
      pending: instrument.pending,
      abnormal: instrument.abnormal,
      仪器编号: instrumentNo,
      仪器名称: String(instrument['仪器名称'] ?? ''),
      检定日期: calDate,
      检定有效期至: addDays(calDate, DEFAULT_PERIOD_DAYS),
      登记编号: `CAL-${String(periodId).padStart(4, '0')}`,
      检定依据: `检定证书（旧工作站迁移：${sourceNo}）`,
      来源登记编号: sourceNo,
      负责人: String(instrument['负责人'] ?? ''),
      生效版本: String(instrument['生效版本'] ?? ''),
      附注: `由旧版仪器登记 ${sourceNo} 迁移生成`,
    })
  }
  return next
}

/** 以当前全量数据为准执行一次迁移，返回新的时段列表（无增量时与原列表一致）。 */
export function ensureCalibrationMigration(): EntryRow[] {
  const store = allRows()
  const migrated = migrateLegacyCalibrations(store.instrument ?? [], store.calibration ?? [])
  if (migrated !== (store.calibration ?? [])) {
    saveRows('calibration', migrated)
  }
  return migrated
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (typeof window === 'undefined' || !window.localStorage) {
    // 无持久化环境（单测）也保持迁移逻辑一致。
    fallback.calibration = migrateLegacyCalibrations(fallback.instrument ?? [], fallback.calibration ?? [])
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    fallback.calibration = migrateLegacyCalibrations(fallback.instrument ?? [], fallback.calibration ?? [])
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    const merged: Record<string, EntryRow[]> = { ...fallback, ...parsed }
    // 上线期间旧工作站数据保留在 instrument 键里，迁移只向 calibration 键增量派生。
    merged.calibration = migrateLegacyCalibrations(
      merged.instrument ?? [],
      merged.calibration ?? [],
    )
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged))
    return merged
  } catch {
    fallback.calibration = migrateLegacyCalibrations(fallback.instrument ?? [], fallback.calibration ?? [])
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let cache: Record<string, EntryRow[]> | null = null

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...allRows(), [key]: rows }
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}
