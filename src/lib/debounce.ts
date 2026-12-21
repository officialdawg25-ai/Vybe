/** Runs `fn` once, `ms` after the last call in a burst. `cancel` drops a pending run (call it on unmount). */
export function debounce(fn: () => void, ms: number): (() => void) & { cancel: () => void } {
  let t: ReturnType<typeof setTimeout> | undefined
  const run = () => { if (t !== undefined) clearTimeout(t); t = setTimeout(() => { t = undefined; fn() }, ms) }
  return Object.assign(run, { cancel: () => { if (t !== undefined) clearTimeout(t); t = undefined } })
}
