/** Ref for a sideways-scrolling rail: keeps the selected item in view without moving the page. */
export function centreSelected(rail: HTMLElement | null) {
  const on = rail?.querySelector<HTMLElement>('[aria-current], [aria-pressed="true"]')
  if (rail && on) rail.scrollLeft = on.offsetLeft - (rail.clientWidth - on.offsetWidth) / 2
}
