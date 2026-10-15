import { atom, read, update } from 'claude-code'
import type { CoreEngineInterface, Register, TurnCompleteReason } from 'claude-code'

import type { Phase } from '../types'
import { recordTurnEnd, registerLens } from './lens'

const phase = atom({ plugin: 'emporium', key: 'phase' } as const, 'idle' as Phase)

const FACES: Readonly<Record<Phase, string>> = {
  idle: '(V)[-_-](V)',
  working: '(V)[o_o](V)',
  warning: '(V)[>_<](V)',
}

// Owner: orange only when the crab needs you, dim otherwise.
const COLORS = { idle: 'subtle', working: 'subtle', warning: 'claude' } as const satisfies Record<Phase, string>

const phaseAfter = (reason: TurnCompleteReason): Phase =>
  reason === 'error' || reason === 'refusal' ? 'warning' : 'idle'

// No .catch: a hook that throws before next is skipped by the engine, which says so; the crab never blocks a prompt.
const setPhase = async ($: Pick<CoreEngineInterface, 'state' | 'ui'>, value: Phase, cause: string) => {
  await update($, phase, () => value)
  $.ui.log(`emporium: phase -> ${value} (${cause})`, { to: 'debug' })
}

export const register: Register = on => {
  registerLens(on)

  on('prompt.submit', async ($, e, next) => {
    await setPhase($, 'working', 'prompt.submit')

    return next(e)
  })

  // A helper's turn carries agentId; only the main loop's end moves the crab.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await setPhase($, phaseAfter(e.reason), `turn.complete ${e.reason}`)
      await recordTurnEnd($)
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const current = await read($, phase)
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box justifyContent="flex-end">
        <Text color={COLORS[current]}>
          {FACES[current]}
        </Text>
      </Box>
    )
  })
}
