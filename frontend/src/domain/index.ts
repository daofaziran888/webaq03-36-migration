import * as sample from './sample'
import * as project from './project'
import * as reagent from './reagent'
import * as instrument from './instrument'
import * as calibration from './calibration'
import * as analysis from './analysis'
import * as curve from './curve'
import * as qc from './qc'
import * as blank from './blank'
import * as parallel from './parallel'
import * as review from './review'
import * as report from './report'
import * as room from './room'
import * as waste from './waste'
import * as clean from './clean'
import * as solution from './solution'
import * as archive from './archive'
import * as trace from './trace'
import * as handover from './handover'

const DOMAINS = {
  sample,
  project,
  reagent,
  instrument,
  calibration,
  analysis,
  curve,
  qc,
  blank,
  parallel,
  review,
  report,
  room,
  waste,
  clean,
  solution,
  archive,
  trace,
  handover,
}

export function domainFor(key: string) {
  const domain = DOMAINS[key as keyof typeof DOMAINS]
  if (!domain) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  return domain
}
