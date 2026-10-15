import { atom, read, update } from 'claude-code'
import type { CoreEngineInterface, Register, RenderChildren } from 'claude-code'

import type { Activity, PlanView, RecentPlan } from '../types'
import { EMPTY_ACTIVITY, describeCall, formatTokens, reduceActivity } from './activity'
import type { ActivityEvent } from './activity'
import { arrange, fit, outline, parsePlan } from './plan'
import type { OutlineRow } from './plan'

type On = Parameters<Register>[0]
type Dollar = Pick<CoreEngineInterface, 'state' | 'fs' | 'store' | 'ui' | 'env'>

export const PANE = 'emporium'
const TITLE = 'PLAN'
const RECENT_KEPT = 3
const LABEL_COLUMNS = 7

const plan = atom({ plugin: 'emporium', key: 'plan' } as const, null as PlanView | null)
const cursor = atom({ plugin: 'emporium', key: 'cursor' } as const, 0)
const toggled = atom({ plugin: 'emporium', key: 'toggled' } as const, [] as readonly string[])
const cwd = atom({ plugin: 'emporium', key: 'cwd' } as const, '')
const recent = atom({ plugin: 'emporium', key: 'recent' } as const, [] as readonly RecentPlan[])
const activity = atom({ plugin: 'emporium', key: 'activity' } as const, EMPTY_ACTIVITY as Activity)

// Per repo, so two repos (or the lab) never overwrite each other's choice.
const planPathKey = (dir: string) => `lens.planPath:${dir}`
const hiddenKey = (dir: string) => `lens.hidden:${dir}`

// Plan files live as <anything>/.claude/plans/<name>.md; their archives are history, not the plan.
const isPlanFile = (path: string) => /\/\.claude\/plans\/[^/]+\.md$/.test(path) && !path.includes('.archive-')

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Helpers that take `$` are function declarations: the engine follows `$` only into declarations.
async function record($: Dollar, event: ActivityEvent) {
  await update($, activity, state => reduceActivity(state, event))
}

// An unreadable plan is drawn as such (tree null), never hidden; the reason goes to the debug log.
async function loadPlan($: Dollar, path: string) {
  const tree = await $.fs.read(path).then(
    text => parsePlan(text),
    error => {
      $.ui.log(`emporium: plan unreadable ${path}: ${errorText(error)}`, { to: 'debug' })
      return null
    },
  )
  await update($, plan, () => ({ path, tree }))
  await $.store.set(planPathKey(await read($, cwd)), path)
  $.ui.log(`emporium: plan read ${path}`, { to: 'debug' })
}

// Offered only while no plan is followed: the newest plan files, by their own titles.
async function findRecent($: Dollar): Promise<RecentPlan[]> {
  const home = await $.env.get('HOME')
  if (home === undefined) return []
  const dir = `${home}/.claude/plans`
  const entries = await $.fs.list(dir).catch(error => {
    $.ui.log(`emporium: no plans folder ${dir}: ${errorText(error)}`, { to: 'debug' })
    return []
  })
  const newest = entries
    .filter(entry => entry.kind === 'file' && isPlanFile(`${dir}/${entry.name}`))
    .toSorted((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, RECENT_KEPT)

  return Promise.all(
    newest.map(async entry => {
      const path = `${dir}/${entry.name}`
      const text = await $.fs.read(path).catch(() => '')
      return { path, title: parsePlan(text).title ?? entry.name, mtimeMs: entry.mtimeMs }
    }),
  )
}

async function refreshRecent($: Dollar) {
  const found = await findRecent($)
  await update($, recent, () => found)
}

async function openPane($: Dollar, how: 'asked' | 'unasked') {
  const opened = await $.ui.open(how === 'asked' ? { id: PANE, title: TITLE, focus: true } : { id: PANE, title: TITLE })
  $.ui.log(`emporium: lens open (${how}): ${opened.isPlaced ? 'placed' : opened.reason}`, { to: 'debug' })
}

const resolvePath = (dir: string, path: string) => (path.startsWith('/') ? path : `${dir}/${path}`)

/**
 * The main loop's turn ended: register.tsx owns the one unmatched turn.complete hook and calls this.
 * A function declaration, not an arrow: the engine follows `$` across files only into declarations.
 */
export async function recordTurnEnd($: Dollar) {
  await record($, { kind: 'turn-end' })
}

const clamp = (at: number, length: number) => Math.max(0, Math.min(at, length - 1))

const flip = (keys: readonly string[], key: string) =>
  keys.includes(key) ? keys.filter(one => one !== key) : [...keys, key]

// vim h on a row that is not open walks to its parent, as a tree view does.
const parentOf = (rows: readonly OutlineRow[], at: number) => {
  const depth = rows[at]?.depth ?? 0
  const before = rows.slice(0, at).map((row, index) => ({ row, index }))
  return before.reverse().find(({ row }) => row.depth < depth)?.index ?? at
}

const MARKS: Readonly<Record<OutlineRow['mark'], string>> = { done: '[x]', abandoned: '[~]', open: '[ ]', section: '' }

const rowText = (row: OutlineRow) => {
  const fold = row.isFoldable ? (row.isOpen ? '▾' : '▸') : ' '
  const body = row.kind === 'section' ? `${row.label.toUpperCase()} ${row.count}` : `${MARKS[row.mark]} ${row.label}`
  return `${'  '.repeat(Math.max(0, row.depth - 1))}${fold} ${body}`
}

const ago = (mtimeMs: number, now: number) => {
  const minutes = Math.max(0, Math.round((now - mtimeMs) / 60_000))
  if (minutes < 60) return `${minutes}m`
  if (minutes < 60 * 48) return `${Math.round(minutes / 60)}h`
  return `${Math.round(minutes / 1440)}d`
}

export const registerLens = (on: On) => {
  on('session.start', async ($, e, next) => {
    await update($, cwd, () => e.cwd)
    await $.command.register({
      name: 'emporium',
      description: 'Open the plan lens: the plan, what Claude is doing, and what it cost',
      argumentHint: '[plan file]',
    })
    const saved = await $.store.get(planPathKey(e.cwd))
    if (typeof saved === 'string') await loadPlan($, saved)
    if ((await read($, plan)) === null) await refreshRecent($)
    if ((await $.store.get(hiddenKey(e.cwd))) !== true) await openPane($, 'unasked')

    return next(e)
  })

  on('command.run', { command: 'emporium' }, async ($, e) => {
    const dir = await read($, cwd)
    const named = e.args.trim()
    const current = await read($, plan)
    if (named !== '') await loadPlan($, resolvePath(dir, named))
    else if (current) await loadPlan($, current.path)
    else await refreshRecent($)
    await $.store.delete(hiddenKey(dir))
    await openPane($, 'asked')

    return { text: 'Plan lens opened.' }
  })

  // A person's close (its mark or key) keeps the lens hidden across sessions until /emporium.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') await $.store.set(hiddenKey(await read($, cwd)), true)
    return next(e)
  })

  // The engine names this session's own plan file in its plan-mode notes; a helper's notes are its own.
  on('prompt.attachment', { type: ['plan_mode', 'plan_mode_exit', 'plan_mode_reentry'] }, async ($, e, next) => {
    const path = e.agentId === undefined && 'detail' in e ? e.detail?.planFilePath : undefined
    const current = await read($, plan)
    if (path !== undefined && path !== current?.path) await loadPlan($, path)

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) await record($, { kind: 'turn-start' })
    return next(e)
  })

  // Every request's tokens count, the helpers' too: that is what the session spent.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if (result.usage) await record($, { kind: 'usage', usage: result.usage })
    return result
  })

  // Observes only: the call runs as it would, and its result comes back unchanged.
  on('tool.call', async ($, e, next) => {
    const isMain = e.agentId === undefined
    const input: Readonly<Record<string, unknown>> = { ...e }
    const text = describeCall(e.tool, input)
    if (isMain) await record($, { kind: 'call-start', text })
    const result = await next(e)
    const isOk = result.deny === undefined && result.isError !== true
    if (isMain) await record($, { kind: 'call-end', text, isOk })
    const path = typeof input.file_path === 'string' ? input.file_path : undefined
    const isPlanWrite = (e.tool === 'Edit' || e.tool === 'Write') && path !== undefined && isPlanFile(path)
    if (isMain && isOk && isPlanWrite) await loadPlan($, path)

    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const view = await read($, plan)
    const offered = view ? [] : await read($, recent)
    const spent = await read($, activity)
    const { body, tray } = view?.tree ? arrange(outline(view.tree, await read($, toggled))) : { body: [], tray: [] }
    const rows = [...body, ...tray]
    const at = clamp(await read($, cursor), rows.length + offered.length)
    const now = Date.now()

    const moveTo = (index: number) => update($, cursor, () => clamp(index, rows.length + offered.length))
    // A fold moves rows (an opened tray section joins the body), so the selection follows the row acted on.
    const toggle = async (key: string) => {
      const keys = await update($, toggled, current => flip(current, key))
      const tree = view?.tree
      if (!tree) return
      const after = arrange(outline(tree, keys))
      const index = [...after.body, ...after.tray].findIndex(row => row.key === key)
      if (index >= 0) await update($, cursor, () => index)
    }
    const follow = (path: string) => loadPlan($, path)
    const open = () => {
      const row = rows[at]
      const pick = offered[at - rows.length]
      if (pick) return follow(pick.path)
      return row?.isFoldable && !row.isOpen ? toggle(row.key) : undefined
    }
    const fold = () => {
      const row = rows[at]
      return row?.isOpen ? toggle(row.key) : moveTo(parentOf(rows, at))
    }
    const hide = async () => {
      await $.store.set(hiddenKey(await read($, cwd)), true)
      await $.ui.close({ id: PANE })
    }
    const pressRow = (index: number) => async () => {
      const row = rows[index]
      if (row?.isFoldable) await toggle(row.key)
      else await moveTo(index)
    }

    const group = (label: string, ...children: RenderChildren[]) => (
      <Box flexDirection="row" marginBottom={1}>
        <Box width={LABEL_COLUMNS} flexShrink={0}>
          <Text dimColor bold>{label}</Text>
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          {children}
        </Box>
      </Box>
    )

    // Cells beside the label column; every string is cut to it here, not left to the renderer.
    const room = Math.max(12, e.props.bodyColumns - LABEL_COLUMNS)
    const trayRoom = Math.max(8, Math.floor(room / Math.max(1, tray.length)) - 3)

    const line = (text: string, props: Record<string, unknown> = {}) => (
      <Text {...props}>{fit(text, room)}</Text>
    )

    const outlineRow = (row: OutlineRow, index: number, width = room) => (
      <Button key={row.key} plain onPress={pressRow(index)}>
        <Text
          inverse={index === at}
          bold={row.isNow}
          dimColor={row.mark === 'done' || row.mark === 'abandoned'}
          strikethrough={row.mark === 'abandoned'}
        >
          {fit(rowText(row), width)}
        </Text>
      </Button>
    )

    const planGroup = () => {
      if (view && !view.tree) return group('PLAN', line('cannot read the plan', { color: 'warning' }), line(view.path.length > room ? `…${view.path.slice(-(room - 1))}` : view.path, { dimColor: true }))
      if (view?.tree) {
        const head = [view.tree.progress, view.tree.title].filter(Boolean).join(' · ')
        return group(
          'PLAN',
          line(head, { bold: true }),
          ...body.map((row, index) => outlineRow(row, index)),
          tray.length > 0 && (
            <Box flexDirection="row" gap={3}>
              {tray.map((row, index) => outlineRow(row, body.length + index, trayRoom))}
            </Box>
          ),
        )
      }
      if (offered.length === 0) return group('PLAN', line('no plan files yet', { bold: true }), line('enter plan mode (shift+tab) and it shows here', { dimColor: true }))
      return group(
        'PLAN',
        line('none followed · pick one', { bold: true }),
        ...offered.map((pick, index) => (
          <Button key={`p:${pick.path}`} plain onPress={() => follow(pick.path)}>
            <Text inverse={rows.length + index === at}>
              {fit(`${pick.title}  ${ago(pick.mtimeMs, now)}`, room)}
            </Text>
          </Button>
        )),
      )
    }

    const doing = spent.doing ?? (spent.last[0] ? `idle · last ${spent.last[0].text}` : 'idle')
    const lastLines = spent.last.length === 0
      ? [line('nothing yet this session', { dimColor: true })]
      : spent.last.map(entry => line(entry.isOk ? entry.text : `${entry.text} · failed`, entry.isOk ? { dimColor: true } : { color: 'warning' }))

    const legend = (
      <Box flexDirection="row" gap={1}>
        <Button key="down" plain dimColor hotkey="j" label="down" onPress={() => moveTo(at + 1)} />
        <Button key="up" plain dimColor hotkey="k" label="up" onPress={() => moveTo(at - 1)} />
        <Button key="open" plain dimColor hotkey="l" label="open" onPress={open} />
        <Button key="fold" plain dimColor hotkey="h" label="fold" onPress={fold} />
        <Button key="hide" plain dimColor hotkey="q" label="hide" onPress={hide} />
      </Box>
    )

    return (
      <Box flexDirection="column" minHeight={e.props.scroll.bodyRows}>
        {planGroup()}
        {group('DOING', line(doing, { bold: spent.doing !== null }))}
        {group('LAST', ...lastLines)}
        {group(
          'SPENT',
          line(`${formatTokens(spent.tokensIn)} in · ${formatTokens(spent.tokensOut)} out`),
          line(`this turn ${formatTokens(spent.turnIn)} in · ${formatTokens(spent.turnOut)} out`, { dimColor: true }),
        )}
        <Box flexGrow={1} />
        {legend}
      </Box>
    )
  })
}
