/** Map pins that would sit on top of each other at this scale are shown as one, with a count. `cell` is in the same units
 *  as x/y. Order is kept, so a group's first member gives it its letter. */
export function groupPins(at: { x: number; y: number }[], cell: number): number[][] {
  const groups: { x: number; y: number; ids: number[] }[] = []
  at.forEach((p, i) => {
    const g = groups.find(q => Math.abs(q.x - p.x) <= cell && Math.abs(q.y - p.y) <= cell)
    if (g) g.ids.push(i)
    else groups.push({ x: p.x, y: p.y, ids: [i] })
  })
  return groups.map(g => g.ids)
}
/** Tapping a group again walks through its plans. */
export const nextInGroup = (ids: number[], sel: number) => ids[(ids.indexOf(sel) + 1) % ids.length]
