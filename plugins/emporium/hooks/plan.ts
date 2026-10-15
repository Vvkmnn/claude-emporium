import type { PlanItem, PlanTree } from '../types'

type Row = { readonly depth: number; readonly item: Omit<PlanItem, 'children'> }

const CHECKBOX = /^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/
const SECTION = /^##\s+(.+?)\s*$/
const TITLE = /^#\s+(.+?)\s*$/
const PROGRESS = /^\*\*Progress:\s*(.+?)\*\*/

// "**Name** — note" or "~~**Name**~~ — note": the bold part names the item, the rest is its note.
const splitItem = (raw: string): { name: string; note: string; isAbandoned: boolean } => {
  const isAbandoned = raw.startsWith('~~')
  const plain = raw.replace(/~~/g, '')
  const bold = /^\*\*(.+?)\*\*\s*(?:[—-]+\s*)?(.*)$/.exec(plain)

  return bold
    ? { name: (bold[1] ?? '').trim().replace(/:$/, ''), note: (bold[2] ?? '').trim(), isAbandoned }
    : { name: plain.trim(), note: '', isAbandoned }
}

// Two spaces (or one tab) per nesting level, as markdown lists indent.
const depthOf = (indent: string) => indent.replace(/\t/g, '  ').length >> 1

const toRow = (text: string, line: number): Row | undefined => {
  const match = CHECKBOX.exec(text)
  if (!match) return undefined
  const { name, note, isAbandoned } = splitItem(match[3] ?? '')

  return { depth: depthOf(match[1] ?? ''), item: { name, note, isDone: match[2] !== ' ', isAbandoned, line } }
}

// Rows arrive in document order; each row owns the deeper rows that follow it.
const nest = (rows: readonly Row[]): PlanItem[] => {
  const build = (start: number, depth: number): { items: PlanItem[]; next: number } => {
    const items: PlanItem[] = []
    let at = start
    for (let row = rows[at]; row !== undefined && row.depth >= depth; row = rows[at]) {
      const inner = build(at + 1, row.depth + 1)
      items.push({ ...row.item, children: inner.items })
      at = inner.next
    }
    return { items, next: at }
  }

  return build(0, Math.min(...rows.map(row => row.depth))).items
}

type Draft = { readonly title: string; readonly rows: readonly Row[] }

/** Parses a plan file into its title, progress line and per-section checkbox tree; tolerates any missing part. */
export const parsePlan = (markdown: string): PlanTree => {
  const lines = markdown.split(/\r?\n/)
  const title = lines.map(text => TITLE.exec(text)?.[1]).find(Boolean)
  const progress = lines.map(text => PROGRESS.exec(text)?.[1]?.trim()).find(Boolean)

  const drafts = lines.reduce<Draft[]>((acc, text, index) => {
    const heading = SECTION.exec(text)?.[1]
    if (heading !== undefined) return [...acc, { title: heading, rows: [] }]
    const last = acc[acc.length - 1]
    const row = last && toRow(text, index + 1)
    return last && row ? [...acc.slice(0, -1), { ...last, rows: [...last.rows, row] }] : acc
  }, [])

  return {
    title,
    progress,
    sections: drafts
      .filter(draft => draft.rows.length > 0)
      .map(draft => ({ title: draft.title, items: nest(draft.rows) })),
  }
}

/** The item being worked: the first open item under "In Progress", else the first open item anywhere. */
export const nowItem = (tree: PlanTree): PlanItem | undefined => {
  const isOpen = (item: PlanItem) => !item.isDone && !item.isAbandoned
  const inProgress = tree.sections.find(section => /in progress/i.test(section.title))

  return inProgress?.items.find(isOpen) ?? tree.sections.flatMap(section => section.items).find(isOpen)
}

export type OutlineRow = {
  readonly key: string
  readonly kind: 'section' | 'item'
  readonly depth: number
  readonly label: string
  readonly mark: 'done' | 'abandoned' | 'open' | 'section'
  readonly count: number
  readonly isFoldable: boolean
  readonly isOpen: boolean
  readonly isNow: boolean
}

/**
 * The order the lens draws rows in: open sections and their items first, then every folded
 * section head together on one tray line, so folded parts cost one row, not one each.
 */
export const arrange = (rows: readonly OutlineRow[]): { body: OutlineRow[]; tray: OutlineRow[] } => {
  const isFoldedHead = (row: OutlineRow) => row.kind === 'section' && !row.isOpen
  return { body: rows.filter(row => !isFoldedHead(row)), tray: rows.filter(isFoldedHead) }
}

/**
 * A line cut to `columns` cells with an ellipsis. The lens cuts every string itself because a
 * Text inside a Button does not honor `wrap: truncate` (seen live 2026-10-15: rows wrapped 2-3 lines).
 */
export const fit = (text: string, columns: number): string => {
  const room = Math.max(1, Math.floor(columns))
  const chars = Array.from(text)
  return chars.length <= room ? text : `${chars.slice(0, room - 1).join('')}…`
}

export const sectionKey = (title: string) => `s:${title}`
export const itemKey = (item: PlanItem) => `i:${item.name}`

const markOf = (item: PlanItem): OutlineRow['mark'] =>
  item.isAbandoned ? 'abandoned' : item.isDone ? 'done' : 'open'

/**
 * The rows the lens draws, in order. Open by default: the In Progress section and the item being
 * worked; everything else folded to one line. A key in `toggled` flips its default.
 */
export const outline = (tree: PlanTree, toggled: readonly string[]): OutlineRow[] => {
  const now = nowItem(tree)
  const flips = new Set(toggled)
  const isOpen = (key: string, byDefault: boolean) => byDefault !== flips.has(key)

  const itemRows = (item: PlanItem, depth: number): OutlineRow[] => {
    const key = itemKey(item)
    const open = isOpen(key, item === now)
    const row: OutlineRow = {
      key,
      kind: 'item',
      depth,
      label: item.name,
      mark: markOf(item),
      count: item.children.length,
      isFoldable: item.children.length > 0,
      isOpen: open && item.children.length > 0,
      isNow: item === now,
    }
    return open ? [row, ...item.children.flatMap(child => itemRows(child, depth + 1))] : [row]
  }

  return tree.sections.flatMap(section => {
    const key = sectionKey(section.title)
    const open = isOpen(key, /in progress/i.test(section.title))
    const head: OutlineRow = {
      key,
      kind: 'section',
      depth: 0,
      label: section.title,
      mark: 'section',
      count: section.items.length,
      isFoldable: true,
      isOpen: open,
      isNow: false,
    }
    return open ? [head, ...section.items.flatMap(item => itemRows(item, 1))] : [head]
  })
}
