import { Navigate, Route, Routes } from 'react-router-dom'
import { AdminOnly } from '../../portals/AdminPortal'
import { Overview, Analytics } from './Overview'
import { People, Person } from './People'
import { Money } from './Money'
import { Providers, Provider, Ai } from './Providers'
import { Events, EventPage, Content, Partners, Market } from './Operations'
import { Support, Case, Comms, Workforce, Reports } from './Office'
import { Config, Security, Engineering, Audit } from './Control'

/** The administration's department screens in one lazy file, with the permission each needs. The database checks again. */
const PAGES: [string, React.ReactElement, (string | string[])?][] = [
  ['analytics', <Analytics />, 'analytics.view'], ['people', <People />, 'users.view'], ['people/:id', <Person />, 'users.view'], ['money', <Money />, ['finance.view', 'costs.view']],
  ['providers', <Providers />, ['infra.view', 'costs.view']], ['providers/:key', <Provider />, ['infra.view', 'costs.view']], ['ai', <Ai />, 'ai.view'], ['events', <Events />, 'events.view'], ['events/:id', <EventPage />, 'events.view'],
  ['content', <Content />, 'content.view'], ['partners', <Partners />, 'partners.view'], ['market', <Market />, 'partners.view'], ['support', <Support />, 'support.view'], ['support/:id', <Case />, 'support.view'], ['comms', <Comms />, 'comms.view'],
  ['workforce', <Workforce />, 'workforce.view'], ['reports', <Reports />, 'reports.view'], ['config', <Config />, 'config.view'], ['security', <Security />], ['engineering', <Engineering />, 'engineering.view'], ['audit', <Audit />, 'audit.view'],
]
export default function Command() {
  return <Routes>
    <Route index element={<Overview />} />
    {PAGES.map(([path, el, need]) => <Route key={path} path={path} element={<AdminOnly need={need}>{el}</AdminOnly>} />)}
    <Route path="*" element={<Navigate to="/admin" replace />} />
  </Routes>
}
