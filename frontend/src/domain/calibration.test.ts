// @ts-nocheck
/**
 * 仪器检定台账换版：多有效时段 + 分析合规门禁 + 迁移可重入 + 交接边界
 */
import { beforeEach, describe, expect, it } from 'vitest'

import { runAction, createEntry } from '@/api/local-service'
import {
  allRows,
  ensureCalibrationMigration,
  listRows,
  migrateLegacyCalibrations,
  saveRows,
} from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  addDays,
  hasActiveCalibration,
  resolveCalibrationEvidence,
} from '@/domain/calibration'
import { handoverReadyAnalyses } from '@/domain/analysis'

function makeRow(overrides: Partial<EntryRow> & Record<string, unknown>): EntryRow {
  return {
    id: overrides.id ?? 1,
    status: overrides.status ?? '已确认',
    pending: overrides.pending ?? false,
    abnormal: overrides.abnormal ?? false,
    ...overrides,
  } as EntryRow
}

function period(overrides: Partial<EntryRow> & Record<string, unknown>): EntryRow {
  return makeRow({
    '仪器编号': 'EQ-1',
    '检定日期': '2026-01-01',
    '检定有效期至': '2026-12-31',
    '登记编号': `CAL-${overrides.id ?? 1}`,
    ...overrides,
  })
}

beforeEach(() => {
  saveRows('instrument', [
    makeRow({ id: 1, status: '已确认', '仪器编号': 'EQ-1', '仪器名称': '气相色谱仪', '检定日期': '2025-06-01', '登记编号': 'INST-0001' }),
    makeRow({ id: 2, status: '待确认', '仪器编号': 'EQ-2', '仪器名称': '液相色谱仪', '检定日期': '2026-02-01', '登记编号': 'INST-0002' }),
  ])
  saveRows('calibration', [])
  saveRows('analysis', [])
})

describe('旧工作站数据迁移 migrateLegacyCalibrations', () => {
  it('按存量登记编号 1:1 派生时段，保留旧检定日期与仪器编号', () => {
    const migrated = ensureCalibrationMigration()
    expect(migrated).toHaveLength(2)
    const eq1 = migrated.find((r) => r['仪器编号'] === 'EQ-1')
    expect(eq1['检定日期']).toBe('2025-06-01')
    expect(eq1['检定有效期至']).toBe(addDays('2025-06-01', 365))
    expect(eq1['来源登记编号']).toBe('INST-0001')
    // 旧工作站录入的仪器登记原样保留
    expect(listRows('instrument')).toHaveLength(2)
    expect(listRows('instrument')[0]['检定日期']).toBe('2025-06-01')
  })

  it('迁移时段继承旧记录办理状态，未核定仪器不会变成已确认依据', () => {
    const migrated = ensureCalibrationMigration()
    const eq2 = migrated.find((r) => r['仪器编号'] === 'EQ-2')
    expect(eq2.status).toBe('待确认')
    expect(hasActiveCalibration(migrated, 'EQ-2', '2026-03-01')).toBe(false)
  })

  it('迁移可重入：重复执行不重复生成时段、不改写已有人工补录', () => {
    const first = ensureCalibrationMigration()
    // 仪器员换版期间补录 EQ-1 的新时段
    saveRows('calibration', [
      ...first,
      period({ id: 99, status: '待确认', '检定日期': '2026-06-01', '检定有效期至': '2027-05-31', '登记编号': 'CAL-NEW' }),
    ])
    const second = ensureCalibrationMigration()
    const third = migrateLegacyCalibrations(listRows('instrument'), listRows('calibration'))
    expect(second).toHaveLength(3)
    expect(third).toHaveLength(3)
    const sourceRefs = third.filter((r) => r['来源登记编号'] === 'INST-0001')
    expect(sourceRefs).toHaveLength(1)
    expect(third.some((r) => r['登记编号'] === 'CAL-NEW')).toBe(true)
  })

  it('迁移按仪器编号隔离，不会让另一台设备的时段取代本设备', () => {
    saveRows('calibration', [
      period({ id: 7, '仪器编号': 'EQ-9', '登记编号': 'CAL-OTHER', '检定日期': '2026-01-01', '检定有效期至': '2026-12-31' }),
    ])
    const migrated = ensureCalibrationMigration()
    const eq1 = migrated.filter((r) => r['仪器编号'] === 'EQ-1')
    expect(eq1.every((r) => r['仪器编号'] === 'EQ-1')).toBe(true)
    expect(resolveCalibrationEvidence(migrated, 'EQ-1', '2026-03-01')?.instrumentNo).toBe('EQ-1')
  })
})

describe('生效检定时段 resolveCalibrationEvidence', () => {
  const periods = [
    period({ id: 1, status: '已确认', '检定日期': '2025-06-01', '检定有效期至': '2026-05-31', '登记编号': 'CAL-OLD' }),
    period({ id: 2, status: '待确认', '检定日期': '2026-06-01', '检定有效期至': '2027-05-31', '登记编号': 'CAL-NEW-PENDING' }),
  ]

  it('历史分析按旧时段继续复核', () => {
    const evidence = resolveCalibrationEvidence(periods, 'EQ-1', '2025-08-10')
    expect(evidence?.periodNo).toBe('CAL-OLD')
  })

  it('暂未生效（待确认）的新检定不能替换原判断', () => {
    // 旧时段已过期、新时段还没签收：当日没有任何有效依据
    expect(resolveCalibrationEvidence(periods, 'EQ-1', '2026-12-01')).toBeNull()
  })

  it('同一仪器两段已确认依据重叠时取检定日期最新的一笔', () => {
    const overlap = [
      ...periods,
      period({ id: 3, status: '已确认', '检定日期': '2026-03-01', '检定有效期至': '2027-02-28', '登记编号': 'CAL-MID' }),
    ]
    const evidence = resolveCalibrationEvidence(overlap, 'EQ-1', '2026-04-01')
    expect(evidence?.periodNo).toBe('CAL-MID')
  })

  it('另一台仪器的有效时段不能顶替', () => {
    const withOther = [
      ...periods,
      period({ id: 4, status: '已确认', '仪器编号': 'EQ-2', '登记编号': 'CAL-EQ2' }),
    ]
    expect(resolveCalibrationEvidence(withOther, 'EQ-1', '2026-12-01')).toBeNull()
    expect(resolveCalibrationEvidence(withOther, 'EQ-2', '2026-06-01')?.periodNo).toBe('CAL-EQ2')
  })

  it('区间端点按闭区间判定', () => {
    expect(resolveCalibrationEvidence(periods, 'EQ-1', '2026-05-31')?.periodNo).toBe('CAL-OLD')
    expect(resolveCalibrationEvidence(periods, 'EQ-1', '2025-06-01')?.periodNo).toBe('CAL-OLD')
    expect(resolveCalibrationEvidence(periods, 'EQ-1', '2026-06-01')).toBeNull()
  })
})

describe('分析正式确认门禁 runAction(提交分析)', () => {
  beforeEach(() => {
    saveRows('calibration', [
      period({ id: 1, status: '已确认', '检定日期': '2025-06-01', '检定有效期至': '2026-05-31', '登记编号': 'CAL-OLD' }),
      period({ id: 2, status: '待确认', '检定日期': '2026-06-01', '检定有效期至': '2027-05-31', '登记编号': 'CAL-NEW' }),
      period({ id: 3, status: '已确认', '仪器编号': 'EQ-2', '检定日期': '2026-01-01', '检定有效期至': '2026-12-31', '登记编号': 'CAL-EQ2' }),
    ])
    saveRows('analysis', [
      makeRow({ id: 1, status: '草稿', '样品编号': 'S-OLD', '检测值': '1.1', '方法编号': 'M-1', '仪器编号': 'EQ-1', '分析日期': '2025-08-10', '登记编号': 'ANAL-0001', '检定依据': '', '检定期快照': '' }),
      makeRow({ id: 2, status: '草稿', '样品编号': 'S-NEW', '检测值': '2.2', '方法编号': 'M-1', '仪器编号': 'EQ-1', '分析日期': '2026-12-01', '登记编号': 'ANAL-0002', '检定依据': '', '检定期快照': '' }),
      makeRow({ id: 3, status: '草稿', '样品编号': 'S-OTHER', '检测值': '3.3', '方法编号': 'M-2', '仪器编号': 'EQ-9', '分析日期': '2026-03-01', '登记编号': 'ANAL-0003', '检定依据': '', '检定期快照': '' }),
      makeRow({ id: 4, status: '已确认', '样品编号': 'S-DONE', '检测值': '4.4', '方法编号': 'M-1', '仪器编号': 'EQ-1', '分析日期': '2025-08-10', '登记编号': 'ANAL-0004', '检定依据': 'CAL-OLD', '检定期快照': '2025-06-01 至 2026-05-31（CAL-OLD）' }),
    ])
  })

  it('有生效时段时确认并快照采用的检定版本', () => {
    const result = runAction('analysis', 1, '提交分析')
    expect(result.ok).toBe(true)
    const row = listRows('analysis').find((r) => r.id === 1)
    expect(row.status).toBe('已确认')
    expect(row['检定依据']).toBe('CAL-OLD')
    expect(row['检定期快照']).toContain('2025-06-01')
    expect(row['检定期快照']).toContain('CAL-OLD')
  })

  it('无有效依据（新检定待确认）时拒绝确认，状态保持草稿', () => {
    const result = runAction('analysis', 2, '提交分析')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('检定时段')
    const row = listRows('analysis').find((r) => r.id === 2)
    expect(row.status).toBe('草稿')
    expect(row['检定依据']).toBe('')
  })

  it('别台仪器的时段不能顶替为依据', () => {
    const result = runAction('analysis', 3, '提交分析')
    expect(result.ok).toBe(false)
    expect(listRows('analysis').find((r) => r.id === 3).status).toBe('草稿')
  })

  it('已确认分析再次执行确认不会重新生成/改写快照（迁移重试幂等）', () => {
    const before = JSON.stringify(listRows('analysis').find((r) => r.id === 4))
    const result = runAction('analysis', 4, '提交分析')
    expect(result.ok).toBe(true)
    const after = JSON.stringify(listRows('analysis').find((r) => r.id === 4))
    expect(after).toBe(before)
  })

  it('新时段签收后，准备启动的新分析按新生效时段确认', () => {
    const periods = listRows('calibration').map((r) =>
      r.id === 2 ? { ...r, status: '已确认', pending: false } : r,
    )
    saveRows('calibration', periods)
    const result = runAction('analysis', 2, '提交分析')
    expect(result.ok).toBe(true)
    expect(listRows('analysis').find((r) => r.id === 2)['检定依据']).toBe('CAL-NEW')
  })

  it('缺少仪器编号/分析日期时拒绝确认', () => {
    saveRows('analysis', [
      makeRow({ id: 10, status: '草稿', '样品编号': 'S-X', '检测值': '1', '方法编号': 'M', '仪器编号': '', '分析日期': '', '登记编号': 'ANAL-0010', '检定依据': '', '检定期快照': '' }),
    ])
    const result = runAction('analysis', 10, '提交分析')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('仪器编号')
  })

  it('允许延后确认：挂到待办等整批移交，不产生检定快照', () => {
    const result = runAction('analysis', 1, '延后确认')
    expect(result.ok).toBe(true)
    const row = listRows('analysis').find((r) => r.id === 1)
    expect(row.status).toBe('待确认')
    expect(row.pending).toBe(true)
    expect(row['检定依据']).toBe('')
    // 整批移交完成后仍可按原时段正式确认
    const confirmed = runAction('analysis', 1, '提交分析')
    expect(confirmed.ok).toBe(true)
    expect(listRows('analysis').find((r) => r.id === 1)['检定依据']).toBe('CAL-OLD')
  })
})

describe('签发排班交接边界 handoverReadyAnalyses', () => {
  function seed() {
    saveRows('analysis', [
      makeRow({ id: 1, status: '已确认', '登记编号': 'ANAL-OK', '仪器编号': 'EQ-1', '检定依据': 'CAL-OLD' }),
      makeRow({ id: 2, status: '已确认', '登记编号': 'ANAL-NO-EVIDENCE', '仪器编号': 'EQ-2', '检定依据': '' }),
      makeRow({ id: 3, status: '待确认', '登记编号': 'ANAL-PENDING', '仪器编号': 'EQ-1', '检定依据': '' }),
    ])
  }

  it('已具资格的原分析允许进入交接，未确认/无依据的留在原待办', () => {
    seed()
    const ready = handoverReadyAnalyses(listRows('analysis'))
    const readyNos = ready.map((r) => r['登记编号'])
    expect(readyNos).toContain('ANAL-OK')
    expect(readyNos).not.toContain('ANAL-NO-EVIDENCE')
    expect(readyNos).not.toContain('ANAL-PENDING')
  })

  it('analysis 领域的交接筛选只认已确认且带检定依据的分析', () => {
    seed()
    const ready = handoverReadyAnalyses(listRows('analysis'))
    expect(ready.map((r) => r.id)).toEqual([1])
  })

  it('别台设备未核定档案始终不可以进已确认队列', () => {
    seed()
    // EQ-2 的时段仍待确认，对应分析即便被误置已确认也无依据，交接筛选必须拦下
    saveRows('calibration', [
      period({ id: 1, status: '待确认', '仪器编号': 'EQ-2', '登记编号': 'CAL-EQ2-PENDING' }),
    ])
    const ready = handoverReadyAnalyses(listRows('analysis'))
    expect(ready.some((r) => r['仪器编号'] === 'EQ-2')).toBe(false)
  })
})

describe('新登记仪器挂起待办时段', () => {
  it('登记仪器后生成草稿时段，签收前不构成有效依据', () => {
    saveRows('calibration', [])
    const result = createEntry('instrument', {
      '仪器编号': 'EQ-NEW',
      '仪器名称': '新仪器',
      '检定日期': '2026-10-01',
    })
    expect(result.ok).toBe(true)
    const periods = listRows('calibration')
    expect(periods).toHaveLength(1)
    expect(periods[0].status).toBe('草稿')
    expect(periods[0]['仪器编号']).toBe('EQ-NEW')
    expect(periods[0]['检定有效期至']).toBe('2027-10-01')
    expect(hasActiveCalibration(periods, 'EQ-NEW', '2026-10-02')).toBe(false)
  })
})
