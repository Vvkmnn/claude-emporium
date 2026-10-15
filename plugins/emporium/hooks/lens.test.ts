import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

type On = Parameters<TestBody>[1]

const SURFACES = ['terminal', 'desktop'] as const

const HOME = '/home/me'
const PLANS = `${HOME}/.claude/plans`
const PATH = `${PLANS}/brave-otter.md`
const CWD = '/repo'

const PLAN = [
  '# Brave otter',
  '**Progress: 1/3 done** | Active: Lens',
  '## Done',
  '- [x] **Crab** — band',
  '## In Progress',
  '- [ ] **Lens** — the outline',
  '  - [x] **Parser**',
  '  - [ ] **Panel**',
  '## Up Next',
  '- [ ] **Gaits**',
].join('\n')

const PANE_PROPS = {
  title: 'PLAN',
  isFocused: true,
  bodyColumns: 40,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
} as const

type Listed = { readonly name: string; readonly mtimeMs: number }

type World = {
  readonly files: Map<string, string>
  readonly opened: { id: string; title?: string; focus?: true }[]
  readonly closed: unknown[]
  readonly registered: unknown[]
  readonly read: string[]
}

type Setup = { files?: Record<string, string>; store?: Record<string, unknown>; listed?: readonly Listed[] }

// The kit's bottom hook throws, so these stand in for the engine beneath the mod and record what it asked of it.
const beneath = (on: On, { files = {}, store = {}, listed = [] }: Setup = {}): World => {
  const world: World = { files: new Map(Object.entries(files)), opened: [], closed: [], registered: [], read: [] }
  mock.store(on, store)
  mock.env(on, { HOME })
  on('ui.log', async () => ({ value: undefined }))
  on('session.start', async (_$, e) => ({ cwd: e.cwd }))
  on('command.register', async (_$, e) => {
    world.registered.push(e)
    return { value: { command: e.name } }
  })
  on('ui.open', async (_$, e) => {
    world.opened.push(e)
    return { value: { isPlaced: true } }
  })
  on('ui.close', async (_$, e) => {
    world.closed.push(e)
    return { value: undefined }
  })
  on('fs.read', async (_$, e) => {
    world.read.push(e.path)
    const text = world.files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: text }
  })
  on('fs.list', async (_$, e) => {
    if (e.path !== PLANS) throw new Error(`ENOENT: ${e.path}`)
    return { value: listed.map(entry => ({ ...entry, kind: 'file', size: 1, isLink: false })) }
  })
  on('prompt.attachment', async (_$, e) => ({ text: e.text }))
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('tool.call', async (_$, e) => ({
    result: { type: 'update', filePath: String((e as { file_path?: string }).file_path), content: '', structuredPatch: [], originalFile: null },
  }) as never)
  return world
}

const START = { cwd: CWD, surface: 'terminal', isInteractive: true } as const

const RUN = {
  command: 'emporium',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 160 },
} as const

const planNote = (path: string, agentId?: string) => ({
  type: 'plan_mode',
  text: 'Plan mode is active.',
  origin: { kind: 'engine' },
  ...(agentId === undefined ? {} : { agentId }),
  detail: { reminder: 'full', planFilePath: path, hasPlan: true },
}) as const

type Found = { text: string; props: Record<string, unknown> }
type Pane = { findAll: (query: { type: string }) => Promise<readonly Found[]>; press: (target: { key: string }) => Promise<unknown> }

const textsOf = async (pane: Pane) => (await pane.findAll({ type: 'Text' })).map(text => text.text)
const selectedOf = async (pane: Pane) => (await pane.findAll({ type: 'Text' })).find(text => text.props.inverse === true)?.text

for (const surface of SURFACES) {
  const mountPane = ($: Engine): Promise<Pane> =>
    $.ui.mount({ plugin: 'emporium', surface, component: 'Pane', requestId: 'emporium', props: PANE_PROPS })

  // Opening

  test(`${surface}: session start registers /emporium with a description`, async ($, on) => {
    const world = beneath(on)
    await $.session.start(START)

    expect(world.registered).toEqual([
      expect.objectContaining({ name: 'emporium', description: expect.stringContaining('plan lens') }),
    ])
  })

  test(`${surface}: session start opens the lens by itself, unfocused`, async ($, on) => {
    const world = beneath(on)
    await $.session.start(START)

    expect(world.opened).toEqual([{ id: 'emporium', title: 'PLAN' }])
  })

  test(`${surface}: a lens the person hid stays hidden at the next session start`, async ($, on) => {
    const world = beneath(on, { store: { [`lens.hidden:${CWD}`]: true } })
    await $.session.start(START)

    expect(world.opened).toEqual([])
  })

  test(`${surface}: /emporium opens the lens focused, clears the hide, and says so`, async ($, on) => {
    const world = beneath(on, { store: { [`lens.hidden:${CWD}`]: true } })
    await $.session.start(START)
    const answer = await $.command.run(RUN)
    await $.session.start(START)

    expect(world.opened).toEqual([
      { id: 'emporium', title: 'PLAN', focus: true },
      { id: 'emporium', title: 'PLAN' },
    ])
    expect(answer).toMatchObject({ text: 'Plan lens opened.' })
  })

  test(`${surface}: q hides the lens and keeps it hidden`, async ($, on) => {
    const world = beneath(on)
    await $.session.start(START)
    const pane = await mountPane($)
    await pane.press({ key: 'hide' })
    await $.session.start(START)

    expect(world.closed).toEqual([expect.objectContaining({ id: 'emporium' })])
    expect(world.opened).toHaveLength(1)
  })

  // Which plan

  test(`${surface}: the plan-mode note names the plan, and the lens draws its outline`, async ($, on) => {
    const world = beneath(on, { files: { [PATH]: PLAN } })
    await $.prompt.attachment(planNote(PATH))
    const texts = await textsOf(await mountPane($))

    expect(world.read).toEqual([PATH])
    expect(texts).toEqual(expect.arrayContaining([
      'PLAN',
      '1/3 done · Brave otter',
      '▾ IN PROGRESS 1',
      '▾ [ ] Lens',
      '    [x] Parser',
      '    [ ] Panel',
      '▸ DONE 1',
      '▸ UP NEXT 1',
    ]))
  })

  test(`${surface}: a helper's plan note is not this session's plan`, async ($, on) => {
    const world = beneath(on, { files: { [PATH]: PLAN } })
    await $.prompt.attachment(planNote(PATH, 'helper-1'))

    expect(world.read).toEqual([])
  })

  test(`${surface}: an edit to the plan re-reads it and the lens redraws`, async ($, on) => {
    const world = beneath(on, { files: { [PATH]: PLAN } })
    await $.prompt.attachment(planNote(PATH))
    const pane = await mountPane($)
    world.files.set(PATH, PLAN.replace('- [ ] **Panel**', '- [x] **Panel**'))
    await $.tool.call({ tool: 'Edit', file_path: PATH, old_string: '[ ] **Panel**', new_string: '[x] **Panel**' })

    expect(await textsOf(pane)).toContain('    [x] Panel')
  })

  test(`${surface}: a write to a plan file adopts it when no note named one`, async ($, on) => {
    const world = beneath(on, { files: { [PATH]: PLAN } })
    await $.tool.call({ tool: 'Write', file_path: PATH, content: PLAN })

    expect(world.read).toEqual([PATH])
  })

  test(`${surface}: edits to other files and to plan archives never read them as the plan`, async ($, on) => {
    const world = beneath(on, { files: { [PATH]: PLAN } })
    await $.tool.call({ tool: 'Edit', file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' })
    await $.tool.call({ tool: 'Write', file_path: `${PLANS}/brave-otter.archive-2026-10-13.md`, content: 'x' })

    expect(world.read).toEqual([])
  })

  test(`${surface}: the plan followed in this repo is followed again at session start`, async ($, on) => {
    const world = beneath(on, { files: { [PATH]: PLAN }, store: { [`lens.planPath:${CWD}`]: PATH, 'lens.planPath:/other': '/x.md' } })
    await $.session.start(START)

    expect(world.read).toEqual([PATH])
  })

  test(`${surface}: /emporium <path> follows the named plan, relative to the repo`, async ($, on) => {
    const world = beneath(on, { files: { [`${CWD}/docs/plan.md`]: PLAN } })
    await $.session.start(START)
    await $.command.run({ ...RUN, args: 'docs/plan.md' })

    expect(world.read).toEqual([`${CWD}/docs/plan.md`])
  })

  test(`${surface}: an unreadable plan is drawn as such, with its path`, async ($, on) => {
    beneath(on)
    await $.prompt.attachment(planNote(PATH))
    const texts = await textsOf(await mountPane($))

    // 33 cells beside the label column: a path that does not fit keeps its end, the file's name.
    expect(texts).toContain('cannot read the plan')
    expect(texts).toContain(`…${PATH.slice(-32)}`)
  })

  // Never empty

  test(`${surface}: with no plan anywhere the lens still says how to get one, and shows the session`, async ($, on) => {
    beneath(on)
    await $.session.start(START)
    const texts = await textsOf(await mountPane($))

    expect(texts).toEqual(expect.arrayContaining(['PLAN', 'no plan files yet', 'DOING', 'idle', 'LAST', 'nothing yet this session', 'SPENT', '0 in · 0 out']))
  })

  test(`${surface}: with no plan followed it offers the newest plan files, newest first, and a press follows one`, async ($, on) => {
    const older = `${PLANS}/old.md`
    const world = beneath(on, {
      files: { [PATH]: PLAN, [older]: '# Old plan' },
      listed: [
        { name: 'old.md', mtimeMs: 1 },
        { name: 'brave-otter.md', mtimeMs: 2 },
        { name: 'brave-otter.archive-2026-10-13.md', mtimeMs: 3 },
        { name: 'notes.txt', mtimeMs: 4 },
      ],
    })
    await $.session.start(START)
    const pane = await mountPane($)
    const texts = await textsOf(pane)
    const offered = texts.slice(texts.indexOf('none followed · pick one'))

    expect(offered[0]).toBe('none followed · pick one')
    expect(offered[1]?.startsWith('Brave otter')).toBe(true)
    expect(offered[2]?.startsWith('Old plan')).toBe(true)
    await pane.press({ key: `p:${PATH}` })
    expect(world.read.at(-1)).toBe(PATH)
    expect(await textsOf(pane)).toContain('1/3 done · Brave otter')
  })

  test(`${surface}: the lens shows the running call, then logs it under LAST`, async ($, on) => {
    beneath(on)
    await $.session.start(START)
    const pane = await mountPane($)
    await $.turn.start({ text: 'go', turnId: 't1' } as never)
    await $.tool.call({ tool: 'Read', file_path: '/repo/hooks/plan.ts' })
    const texts = await textsOf(pane)

    expect(texts).toEqual(expect.arrayContaining(['thinking', 'read plan.ts']))
  })

  // Keys and clicks

  test(`${surface}: j and k move the selection; l opens and h folds the selected row`, async ($, on) => {
    beneath(on, { files: { [PATH]: PLAN } })
    await $.prompt.attachment(planNote(PATH))
    const pane = await mountPane($)

    expect(await selectedOf(pane)).toBe('▾ IN PROGRESS 1')
    for (const _ of [1, 2, 3, 4]) await pane.press({ key: 'down' })
    expect(await selectedOf(pane)).toBe('▸ DONE 1')
    await pane.press({ key: 'open' })
    expect(await textsOf(pane)).toContain('  [x] Crab')
    expect(await selectedOf(pane)).toBe('▾ DONE 1')
    await pane.press({ key: 'fold' })
    expect(await textsOf(pane)).not.toContain('  [x] Crab')
    await pane.press({ key: 'up' })
    expect(await selectedOf(pane)).toBe('    [ ] Panel')
  })

  test(`${surface}: h on a row that is not open walks to its parent`, async ($, on) => {
    beneath(on, { files: { [PATH]: PLAN } })
    await $.prompt.attachment(planNote(PATH))
    const pane = await mountPane($)
    for (const _ of [1, 2]) await pane.press({ key: 'down' })

    expect(await selectedOf(pane)).toBe('    [x] Parser')
    await pane.press({ key: 'fold' })
    expect(await selectedOf(pane)).toBe('▾ [ ] Lens')
  })

  test(`${surface}: clicking a folded section on the tray opens it`, async ($, on) => {
    beneath(on, { files: { [PATH]: PLAN } })
    await $.prompt.attachment(planNote(PATH))
    const pane = await mountPane($)
    await pane.press({ key: 's:Up Next' })

    expect(await textsOf(pane)).toEqual(expect.arrayContaining(['▾ UP NEXT 1', '  [ ] Gaits']))
  })

  test(`${surface}: every key is drawn as a labeled button bound to its vim key`, async ($, on) => {
    beneath(on)
    const pane = await mountPane($)
    const buttons = (await pane.findAll({ type: 'Button' })) as unknown as readonly { key: string; props: Record<string, unknown> }[]

    expect(buttons.map(button => [button.key, button.props.hotkey, button.props.label])).toEqual([
      ['down', 'j', 'down'],
      ['up', 'k', 'up'],
      ['open', 'l', 'open'],
      ['fold', 'h', 'fold'],
      ['hide', 'q', 'hide'],
    ])
  })
}
