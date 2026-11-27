/** One approval and one implementation dispatch per planning turn, across all backends. */
export function createPlanHandoff(options: {
  requestApproval: (plan: string) => Promise<boolean>
  onPlan: (plan: string) => void
  assertActive?: () => void
}) {
  let approved = false
  let committed = false
  let pending: Promise<boolean> | undefined
  return {
    isApproved: () => approved,
    request(plan: string): Promise<boolean> {
      if (approved) return Promise.resolve(true)
      if (pending) return pending
      pending = (async () => {
        options.assertActive?.()
        options.onPlan(plan)
        const accepted = await options.requestApproval(plan)
        options.assertActive?.()
        approved = accepted
        return accepted
      })().finally(() => { pending = undefined })
      return pending
    },
    /** Call only after the planning response and plan artifact have been persisted. */
    commit(clearMode: () => void, launch: (prompt: string) => Promise<unknown>, onError: (error: unknown) => void): boolean {
      if (!approved || committed) return false
      options.assertActive?.()
      clearMode()
      committed = true
      setTimeout(() => {
        void Promise.resolve().then(() => {
          options.assertActive?.()
          return launch('Implement the approved plan now. Continue until it is fully complete, then verify the result.')
        }).catch(onError)
      }, 0)
      return true
    },
  }
}
