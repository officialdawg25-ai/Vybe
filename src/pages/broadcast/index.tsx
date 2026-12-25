import { Route, Routes } from 'react-router-dom'
import BroadcastWatch from './BroadcastWatch'
import BroadcastControl from './BroadcastControl'

/** /app/broadcast/…: event broadcasts, one lazy chunk apart from VYBE Live. */
export default function BroadcastRoutes() {
  return (
    <Routes>
      <Route path=":id" element={<BroadcastWatch />} />
      <Route path=":id/control" element={<BroadcastControl />} />
    </Routes>
  )
}
