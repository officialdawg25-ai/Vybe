import type { ReactNode } from 'react'
import { useBackClose } from '../../lib/backClose'
import { Sheet } from '../../ui'

/** A sheet that Android Back (and the browser's) closes, without leaving the screen underneath. */
export function BackSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const close = useBackClose(onClose)
  return <Sheet title={title} onClose={close}>{children}</Sheet>
}
