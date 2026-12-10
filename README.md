# 实验室分析记录

登记送检样品与检测项目，管理试剂标液与质控核查，生成分析报告与归档记录。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 样品登记 | `sample` | 样品登记 | 样品编号、样品名称、采样点位 |
| 检测项目 | `project` | 检测项目 | 样品编号、检测指标、检测标准 |
| 试剂管理 | `reagent` | 试剂管理 | 试剂名称、批号信息、有效期 |
| 仪器登记 | `instrument` | 仪器登记 | 仪器编号、仪器名称、检定日期（旧工作站单检定日期台账，原样保留） |
| 检定时段 | `calibration` | 检定时段 | 仪器编号、检定日期、检定有效期至、检定依据、来源登记编号 |
| 分析记录 | `analysis` | 分析记录 | 样品编号、检测值、方法编号、仪器编号、分析日期、检定依据、检定期快照 |
| 标准曲线 | `curve` | 标准曲线 | 曲线编号、相关系数、截距值 |
| 质控样 | `qc` | 质控样 | 质控编号、标称值、实测值 |
| 空白实验 | `blank` | 空白实验 | 空白编号、检测指标、空白值 |
| 平行样 | `parallel` | 平行样 | 样品编号、平行序号、相对偏差 |
| 结果复核 | `review` | 结果复核 | 分析编号、复核结论、复核人 |
| 检测报告 | `report` | 检测报告 | 报告编号、委托单位、签发日期 |
| 温湿度记 | `room` | 温湿度记 | 房间编号、温度读数、湿度读数 |
| 废液记录 | `waste` | 废液记录 | 废液类别、产生量、处置方式 |
| 器皿清洗 | `clean` | 器皿清洗 | 器皿名称、清洗方式、清洗日期 |
| 标准溶液 | `solution` | 标准溶液 | 溶液名称、配制浓度、配制日期 |
| 记录归档 | `archive` | 记录归档 | 档案编号、归档日期、保存年限 |
| 样品追溯 | `trace` | 样品追溯 | 样品编号、流转节点、当前状态 |
| 分析交接 | `handover` | 分析交接 | 交班人员、接班人员、待检样品 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `lab-analysis-desk:entries` 这一项，或调用 `resetModule(模块)`。

## 仪器检定台账换版（单检定日期 → 多次有效时段）

旧版每台设备只存一条检定日期，新版把检定依据拆到 `calibration`（检定时段）模块，
一台仪器可同时存在多段时段，核心规则在 `frontend/src/domain/calibration.ts`：

- **存量迁移保留旧数据**：`local-store` 每次加载都执行一次纯增量迁移，把
  `instrument` 里的旧记录按「来源登记编号 + 仪器编号 + 检定日期」1:1 派生为时段
  （有效期默认 365 天）。旧仪器登记原样保留；迁移可重入，重试不会重复生成，
  也不会覆盖仪器员人工补录的新时段；时段严格按仪器编号隔离，不会被另一台设备取代。
- **只认真正生效的时段**：`resolveCalibrationEvidence` 只取「已确认」且分析日期落在
  `[检定日期, 检定有效期至]` 闭区间内的本仪器时段；草稿/待确认（暂未生效的新检定）
  一律不参与。同一仪器两段依据重叠时取检定日期最新、再取后签收的一笔，结果可复现。
- **分析确认门禁与不可变快照**：分析记录「提交分析」正式确认时，必须按仪器编号与
  分析日期核得到生效时段，并把时段登记编号（正式签收的检定版本）与区间快照写回
  「检定依据 / 检定期快照」。无有效依据的结果不能确认；已带快照的历史判断不再重算，
  换版或迁移重试都不会改写旧分析、也不会重复生成确认。
- **交接边界**：只有「已确认且带检定依据」的分析能进签发排班的下一步工作
  （`domain/analysis.ts` 的 `handoverReadyAnalyses`）；别台设备未核定的档案始终
  留在原待办，进不了已确认队列。

## 端到端验证（真实 Chromium）

`e2e/` 下的脚本通过 CDP 驱动本机 Chromium（不引入额外依赖），验证生产构建：

```bash
cd frontend && npm ci && npm run build && npm run preview -- --port 4173
cd ../e2e
node production-ledger.mjs   # 272 条生产台账：390×844 视口、长列表滚动、存量迁移幂等
node eq1-cutover.mjs         # EQ-1 换版：双时段、确认门禁、快照不可变、交接边界
```

截图输出到 `e2e/out/`（已在 `.gitignore` 中忽略）。容器内若无中文字体，截图里的
汉字会显示为方块，但 DOM 断言不受影响。
