import { expect, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

type On = Parameters<TestBody>[1]

const SURFACES = ['terminal', 'desktop'] as const

const BAND_PROPS = {
  hasSurvey: false,
  isWorking: false,
  maxRows: 1,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 1 },
  view: {},
}

const TURN = { answer: '', durationMs: 10, isAborted: false, turnId: 't1' }

const PROMPT = { text: 'fix the test', wait: false, origin: { kind: 'composer' } } as const

// Text carries no key, and the band draws exactly one Text: the crab.
const CRAB = { type: 'Text' }

type Logged = { text: string; to: string }

// The kit's bottom hook throws, so these stand in for the engine beneath the mod; returns the lines the mod logged.
const beneath = (on: On): Logged[] => {
  const logged: Logged[] = []
  on('ui.log', async (_$, e) => {
    logged.push({ text: e.text, to: e.to })
    return { value: undefined }
  })
  on('prompt.submit', async (_$, e) => ({ text: e.text }))
  on('turn.complete', async () => ({ text: '' }))
  on('ui.render', { component: 'AbovePrompt' }, async () => ({
    type: 'Box',
    props: { key: 'engine-band' },
    children: [],
  }))

  return logged
}

for (const surface of SURFACES) {
  const mountBand = ($: Engine, props = BAND_PROPS) =>
    $.ui.mount({ plugin: 'emporium', surface, component: 'AbovePrompt', props })

  test(`${surface}: idle crab before any prompt`, async ($, on) => {
    beneath(on)
    const crab = await (await mountBand($)).find(CRAB)

    expect(crab?.text).toBe('(V)[-_-](V)')
    expect(crab?.props.color).toBe('subtle')
  })

  test(`${surface}: a submitted prompt makes the crab work`, async ($, on) => {
    beneath(on)
    const band = await mountBand($)
    await $.prompt.submit(PROMPT)
    const crab = await band.find(CRAB)

    expect(crab?.text).toBe('(V)[o_o](V)')
    expect(crab?.props.color).toBe('subtle')
  })

  test(`${surface}: each crab change is traced to the debug log only`, async ($, on) => {
    const traced = beneath(on)
    await $.prompt.submit(PROMPT)
    await $.turn.complete({ ...TURN, reason: 'error' })

    expect(traced).toEqual([
      { text: 'emporium: phase -> working (prompt.submit)', to: 'debug' },
      { text: 'emporium: phase -> warning (turn.complete error)', to: 'debug' },
    ])
  })

  // The engine skips a state.set hook that throws, so a broken plugin beneath cannot stall the prompt or the crab.
  test(`${surface}: a throwing state hook beneath neither blocks the prompt nor the crab`, async ($, on) => {
    beneath(on)
    on('state.set', { plugin: 'emporium', key: 'phase' }, async () => {
      throw new Error('disk full')
    })
    const band = await mountBand($)
    const result = await $.prompt.submit(PROMPT)

    expect(result).toEqual({ text: PROMPT.text })
    expect((await band.find(CRAB))?.text).toBe('(V)[o_o](V)')
  })

  test(`${surface}: an answered turn returns the crab to idle`, async ($, on) => {
    beneath(on)
    const band = await mountBand($)
    await $.prompt.submit(PROMPT)
    await $.turn.complete({ ...TURN, reason: 'answer' })

    expect((await band.find(CRAB))?.text).toBe('(V)[-_-](V)')
  })

  test(`${surface}: an errored turn leaves the crab warning`, async ($, on) => {
    beneath(on)
    const band = await mountBand($)
    await $.prompt.submit(PROMPT)
    await $.turn.complete({ ...TURN, reason: 'error' })
    const crab = await band.find(CRAB)

    expect(crab?.text).toBe('(V)[>_<](V)')
    expect(crab?.props.color).toBe('claude')
  })

  test(`${surface}: a refused turn leaves the crab warning`, async ($, on) => {
    beneath(on)
    const band = await mountBand($)
    await $.prompt.submit(PROMPT)
    await $.turn.complete({ ...TURN, reason: 'refusal', refusal: { category: null, explanation: null } })

    expect((await band.find(CRAB))?.text).toBe('(V)[>_<](V)')
  })

  test(`${surface}: a helper's finished turn does not move the crab`, async ($, on) => {
    beneath(on)
    const band = await mountBand($)
    await $.prompt.submit(PROMPT)
    await $.turn.complete({ ...TURN, reason: 'error', agentId: 'helper-1' })

    expect((await band.find(CRAB))?.text).toBe('(V)[o_o](V)')
  })

  test(`${surface}: the band yields to the engine while a survey shows`, async ($, on) => {
    beneath(on)
    const band = await mountBand($, { ...BAND_PROPS, hasSurvey: true })

    expect(await band.find(CRAB)).toBeUndefined()
    expect(await band.find({ key: 'engine-band' })).toBeDefined()
  })
}
