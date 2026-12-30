import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export function taskFileHash(datasetDir) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(datasetDir,'tasks.jsonl'))).digest('hex')
}

// A cluster ordinal can refer to a different set of nets after an export.
export function checkRunDataset(datasetDir,runDir) {
  const summaryPath=path.join(runDir,'run-summary.json')
  const summary=fs.existsSync(summaryPath) ? JSON.parse(fs.readFileSync(summaryPath,'utf8')) : {}
  if (summary.tasksSha256 !== taskFileHash(datasetDir)) {
    throw Error('候选记录与当前任务清单不一致或缺少清单哈希，请从当前数据集重新生成候选')
  }
}
