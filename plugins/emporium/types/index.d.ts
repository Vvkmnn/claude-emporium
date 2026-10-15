export type Phase = 'idle' | 'working' | 'warning'

export type PlanItem = {
  readonly name: string
  readonly note: string
  readonly isDone: boolean
  readonly isAbandoned: boolean
  readonly line: number
  readonly children: readonly PlanItem[]
}

export type PlanSection = { readonly title: string; readonly items: readonly PlanItem[] }

export type PlanTree = {
  readonly title: string | undefined
  readonly progress: string | undefined
  readonly sections: readonly PlanSection[]
}

/** The plan the lens follows: its path, and its tree, or null while the file cannot be read. */
export type PlanView = { readonly path: string; readonly tree: PlanTree | null }

/** A plan file offered when none is followed yet: newest first. */
export type RecentPlan = { readonly path: string; readonly title: string; readonly mtimeMs: number }

export type ActivityLine = { readonly text: string; readonly isOk: boolean }

/** What the main loop is doing and has done, and the tokens the session and this turn have spent. */
export type Activity = {
  readonly doing: string | null
  readonly last: readonly ActivityLine[]
  readonly tokensIn: number
  readonly tokensOut: number
  readonly turnIn: number
  readonly turnOut: number
}

declare module 'claude-code' {
  interface PluginState {
    emporium: {
      phase: Phase
      plan: PlanView | null
      cursor: number
      toggled: readonly string[]
      cwd: string
      recent: readonly RecentPlan[]
      activity: Activity
    }
  }
}
