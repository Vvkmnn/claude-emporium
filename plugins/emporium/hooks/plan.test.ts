import { expect, test } from 'claude-code/testing'

import { arrange, fit, itemKey, nowItem, outline, parsePlan, sectionKey } from './plan'

const PLAN = [
  '# Emporium: a HUD',
  '',
  '**Progress: 2/14 done** | Active: Slice 2',
  '',
  '## Done',
  '',
  '- [x] **Slice 1, crab band** — crab live in the band',
  '- [x] ~~**Crab button**~~ — superseded: the plan comes first',
  '',
  '## In Progress',
  '',
  '- [ ] **Slice 2: the Plan lens** — the top need',
  '  - Context, owner words (not a checkbox, ignored)',
  '  - [x] **2a Outline** — parser',
  '  - [ ] **2b Watching** — edit marks',
  '    - [ ] deeper step',
  '',
  '## Up Next',
  '',
  '- [ ] **Rename + validate** — forced',
  '',
  '---',
  '',
  '## Detail: Foundation',
  '',
  'Prose only, no checkboxes.',
].join('\n')

test('reads title, progress and only the sections that hold checkboxes', () => {
  const tree = parsePlan(PLAN)

  expect(tree.title).toBe('Emporium: a HUD')
  expect(tree.progress).toBe('2/14 done')
  expect(tree.sections.map(section => section.title)).toEqual(['Done', 'In Progress', 'Up Next'])
})

test('splits the bold name from the note and marks done and abandoned', () => {
  const [first, second] = parsePlan(PLAN).sections[0]?.items ?? []

  expect(first).toMatchObject({ name: 'Slice 1, crab band', note: 'crab live in the band', isDone: true, isAbandoned: false, line: 7 })
  expect(second).toMatchObject({ name: 'Crab button', note: 'superseded: the plan comes first', isDone: true, isAbandoned: true })
})

test('nests checkbox children by indent and skips plain bullets', () => {
  const [lens] = parsePlan(PLAN).sections[1]?.items ?? []

  expect(lens?.children.map(child => child.name)).toEqual(['2a Outline', '2b Watching'])
  expect(lens?.children[1]?.children.map(child => child.name)).toEqual(['deeper step'])
})

test('now is the first open item under In Progress', () => {
  expect(nowItem(parsePlan(PLAN))?.name).toBe('Slice 2: the Plan lens')
})

test('now falls back to the first open item anywhere when In Progress is missing or done', () => {
  const plan = ['## Done', '- [x] **a**', '## Up Next', '- [ ] **b** — next'].join('\n')

  expect(nowItem(parsePlan(plan))?.name).toBe('b')
})

test('now is undefined when every item is done or abandoned', () => {
  const plan = ['## Done', '- [x] **a**', '- [x] ~~**b**~~ — dropped'].join('\n')

  expect(nowItem(parsePlan(plan))).toBeUndefined()
})

test('a plan without title, progress or sections parses empty, never throws', () => {
  expect(parsePlan('')).toEqual({ title: undefined, progress: undefined, sections: [] })
  expect(parsePlan('- [ ] **orphan** before any heading')).toEqual({ title: undefined, progress: undefined, sections: [] })
})

test('accepts CRLF, tabs, star bullets, capital X and unbolded items', () => {
  const plan = '## In Progress\r\n* [X] plain done\r\n* [ ] **b**\r\n\t- [ ] tabbed child\r\n'
  const items = parsePlan(plan).sections[0]?.items ?? []

  expect(items.map(item => [item.name, item.isDone])).toEqual([['plain done', true], ['b', false]])
  expect(items[1]?.children.map(child => child.name)).toEqual(['tabbed child'])
})

test('a child indented deeper than its section start still nests under the shallowest item', () => {
  const plan = ['## In Progress', '  - [ ] **indented top**', '      - [ ] **far child**'].join('\n')
  const [top] = parsePlan(plan).sections[0]?.items ?? []

  expect(top?.name).toBe('indented top')
  expect(top?.children.map(child => child.name)).toEqual(['far child'])
})

test('a bold name written with a trailing colon drops the colon', () => {
  const [item] = parsePlan('## Up Next\n- [ ] **2a Outline:** parse the plan').sections[0]?.items ?? []

  expect(item).toMatchObject({ name: '2a Outline', note: 'parse the plan' })
})

const labels = (toggled: readonly string[] = []) =>
  outline(parsePlan(PLAN), toggled).map(row => `${'.'.repeat(row.depth)}${row.label}${row.isOpen ? ' -' : row.isFoldable ? ' +' : ''}`)

test('outline opens In Progress and the item being worked, folds the rest to one line', () => {
  expect(labels()).toEqual([
    'Done +',
    'In Progress -',
    '.Slice 2: the Plan lens -',
    '..2a Outline',
    '..2b Watching +',
    'Up Next +',
  ])
})

test('outline marks the item being worked and counts what a folded row holds', () => {
  const rows = outline(parsePlan(PLAN), [])

  expect(rows.filter(row => row.isNow).map(row => row.label)).toEqual(['Slice 2: the Plan lens'])
  expect(rows.find(row => row.label === 'Done')).toMatchObject({ kind: 'section', count: 2, isOpen: false })
})

test('a toggled key flips its default: folded opens, open folds', () => {
  const tree = parsePlan(PLAN)
  const watching = tree.sections[1]?.items[0]?.children[1]
  const toggled = [sectionKey('Done'), sectionKey('In Progress'), ...(watching ? [itemKey(watching)] : [])]

  expect(labels(toggled)).toEqual([
    'Done -',
    '.Slice 1, crab band',
    '.Crab button',
    'In Progress +',
    'Up Next +',
  ])
  expect(labels([sectionKey('Up Next')]).slice(-2)).toEqual(['Up Next -', '.Rename + validate'])
})

test('an item opened inside a folded parent stays hidden until the parent opens', () => {
  const tree = parsePlan(PLAN)
  const lens = tree.sections[1]?.items[0]
  const watching = lens?.children[1]
  const both = [...(lens ? [itemKey(lens)] : []), ...(watching ? [itemKey(watching)] : [])]

  expect(labels(both)).toEqual(['Done +', 'In Progress -', '.Slice 2: the Plan lens +', 'Up Next +'])
})

test('arrange puts open sections first and gathers folded section heads onto the tray', () => {
  const { body, tray } = arrange(outline(parsePlan(PLAN), []))

  expect(body.map(row => row.label)).toEqual(['In Progress', 'Slice 2: the Plan lens', '2a Outline', '2b Watching'])
  expect(tray.map(row => row.label)).toEqual(['Done', 'Up Next'])
})

test('fit keeps a line that fits and cuts a longer one to the cell count with an ellipsis', () => {
  expect(fit('short', 10)).toBe('short')
  expect(fit('exactly10!', 10)).toBe('exactly10!')
  expect(fit('a much longer line', 10)).toBe('a much lo…')
  expect(fit('▾ [ ] Lens and more', 8)).toBe('▾ [ ] L…')
  expect(fit('anything', 0)).toBe('…')
})

test('outline of an empty plan is empty', () => {
  expect(outline(parsePlan(''), [])).toEqual([])
})

test('a 40 KB plan parses every item', () => {
  const rows = Array.from({ length: 800 }, (_, n) => `- [ ] **item ${n}** — ${'x'.repeat(40)}`)
  const tree = parsePlan(['## Up Next', ...rows].join('\n'))

  expect(tree.sections[0]?.items).toHaveLength(800)
  expect(tree.sections[0]?.items[799]?.name).toBe('item 799')
})
