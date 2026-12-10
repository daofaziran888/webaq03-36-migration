import type { EntryRow } from '@/data/types'

export const MODULE = 'analysis'
export const ENTITY = '分析记录'
export const NAME = '分析记录'
export const OPERATION_TERM = '提交分析'
export const FIELDS = [
  '样品编号',
  '检测值',
  '方法编号',
  '仪器编号',
  '分析日期',
  '检定依据',
  '检定期快照',
  '登记编号',
  '负责人',
  '生效版本',
  '附注',
]
export const REQUIRED_FIELDS = ['样品编号', '检测值', '方法编号', '仪器编号', '分析日期']
/** 检定依据与检定期快照由系统在正式确认时按真实生效时段回填，不允许手工伪造。 */
export const READONLY_FIELDS = ['检定依据', '检定期快照']
export const STATUS_ORDER = ['草稿', '待确认', '已确认', '已撤回']
/** 只有正式确认动作才需要检定依据门禁。 */
export const CONFIRM_ACTION = '提交分析'
/** 整批移交未完成时可先挂起，等待移交完成后再正式确认；挂起不产生检定快照。 */
export const DEFER_ACTION = '延后确认'

export const ACTION_RULES: Record<string, string> = {
  提交分析: '已确认',
  延后确认: '待确认',
  提交确认: '待确认',
  撤回记录: '已撤回',
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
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

/**
 * 签发排班可接手的下一步工作：只有正式确认、且带得到检定依据快照的分析才允许交接。
 * 缺少有效依据的结果不能当作已确认，其他设备未核定的档案也始终进不了已确认队列。
 */
export function handoverReadyAnalyses(rows: EntryRow[]): EntryRow[] {
  return rows.filter(
    (row) => row.status === '已确认' && Boolean(String(row['检定依据'] ?? '').trim()),
  )
}

/** 已正式确认的分析在迁移重试/再次进入时不应重复生成确认，这里只认不可变快照。 */
export function hasComplianceSnapshot(row: EntryRow): boolean {
  return Boolean(String(row['检定依据'] ?? '').trim())
}
