import excluded from './pcbExcludedSources.json'

/** Applies to archived training and evaluation only, never to live design edits. */
export function isExcludedPcbSource(row: {
  boardId?: string
  familyId?: string
  projectName?: string
  taskId?: string
  fileName?: string
}) {
  const name = [row.familyId, row.projectName, row.fileName].join(' ').normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  return excluded.boardIds.some(id => row.boardId === id || row.taskId?.startsWith(id + '_')) ||
    excluded.familyPrefixes.some(prefix => row.familyId?.startsWith(prefix)) ||
    excluded.names.some(label => name.includes(label.toLowerCase())) ||
    /51(?:单片机)?最小系统/.test(name.replace(/[-_.·]/g, ''))
}
