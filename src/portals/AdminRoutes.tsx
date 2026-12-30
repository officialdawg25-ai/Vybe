import { lazy } from 'react'
import { Route, Routes } from 'react-router-dom'
import { AdminHome, AdminOnly, AdminPortal } from './AdminPortal'

const AdminFinance = lazy(() => import('../pages/admin/Finance'))
const AdminTrust = lazy(() => import('../pages/admin/Trust'))
const AdminPrivacy = lazy(() => import('../pages/admin/Privacy'))
const Moderation = lazy(() => import('../pages/Admin'))
const Command = lazy(() => import('../pages/command'))
const AdminControlPage = lazy(() => import('../pages/admin/Control').then(m => ({ default: m.AdminControl })))
const AdminSounds = lazy(() => import('../pages/admin/Sounds'))
const AdminMusic = lazy(() => import('../pages/admin/Music'))
const AdminVerification = lazy(() => import('../pages/admin/Verification'))
const AdminSponsorship = lazy(() => import('../pages/admin/Sponsorship'))
const AdminResolution = lazy(() => import('../pages/admin/Bookings').then(m => ({ default: m.Resolution })))
const AdminBookings = lazy(() => import('../pages/admin/Bookings').then(m => ({ default: m.BookingsAdmin })))
const AdminDiscover = lazy(() => import('../pages/admin/Discover'))
const AdminPerformance = lazy(() => import('../pages/admin/Performance'))
const AdminIntelligence = lazy(() => import('../pages/admin/Intelligence'))
const AdminCommunityPlans = lazy(() => import('../pages/admin/CommunityPlans'))
const AdminRecaps = lazy(() => import('../pages/admin/Recaps'))

const Promos = lazy(() => import('../pages/admin/Promos'))
const BrandHero = lazy(() => import('../pages/admin/BrandHero'))

function AdminRecapsPage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Recaps</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Experiences, moderation and Studio plans</p>
      <AdminRecaps />
    </>
  )
}

function AdminMusicPage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Music library</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Songs members can attach to posts</p>
      <AdminMusic />
    </>
  )
}

function AdminPerformancePage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Performance</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Measured on members’ own devices</p>
      <AdminPerformance />
    </>
  )
}

function AdminResolutionPage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Resolution Centre</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Booking disputes: independent review, second reviewer for high value, one appeal</p>
      <AdminResolution />
    </>
  )
}

function AdminCommunityPlansPage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Community plans</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Membership plans sent for review by community owners</p>
      <AdminCommunityPlans />
    </>
  )
}

function AdminBookingsPage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Protected bookings</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Name claims, refunds to record, reconciliation and settings</p>
      <AdminBookings />
    </>
  )
}

function AdminIntelligencePage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Intelligence</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Workers AI use, switches and the free daily budget</p>
      <AdminIntelligence />
    </>
  )
}

function AdminSponsorshipPage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Sponsored posts</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Review boosts, record refunds, set package prices</p>
      <AdminSponsorship />
    </>
  )
}

function AdminVerificationPage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>VYBE Verified</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Plans, prices and the badge</p>
      <AdminVerification />
    </>
  )
}

function DiscoverAdminPage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Discover</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Categories and maps</p>
      <AdminDiscover />
    </>
  )
}

function PromosPage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Promotions</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Brand &amp; Experience</p>
      <Promos />
    </>
  )
}

function BrandPage() {
  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Authentication hero</h1>
      <p className="t-meta" style={{ marginBottom: 16 }}>Brand &amp; Experience</p>
      <BrandHero />
    </>
  )
}

/** Everything under /admin, kept out of the file members download at start-up. */
export default function AdminRoutes() {
  return <Routes>
    <Route element={<AdminPortal />}>
      <Route index element={<AdminHome overview={<Command />} moderation={<Moderation />} />} />
      <Route path="moderation" element={<Moderation />} />
      <Route path="*" element={<Command />} />
      <Route path="resolution" element={<AdminResolutionPage />} />
      <Route path="control" element={<AdminOnly><AdminControlPage /></AdminOnly>} />
      <Route path="bookings" element={<AdminOnly><AdminBookingsPage /></AdminOnly>} />
      <Route path="brand" element={<AdminOnly><BrandPage /></AdminOnly>} />
      <Route path="discover" element={<AdminOnly><DiscoverAdminPage /></AdminOnly>} />
      <Route path="music" element={<AdminOnly><AdminMusicPage /></AdminOnly>} />
      <Route path="verification" element={<AdminOnly><AdminVerificationPage /></AdminOnly>} />
      <Route path="sponsorship" element={<AdminOnly><AdminSponsorshipPage /></AdminOnly>} />
      <Route path="recaps" element={<AdminOnly><AdminRecapsPage /></AdminOnly>} />
      <Route path="sounds" element={<AdminOnly><AdminSounds /></AdminOnly>} />
      <Route path="promos" element={<AdminOnly><PromosPage /></AdminOnly>} />
      <Route path="finance" element={<AdminOnly><AdminFinance /></AdminOnly>} />
      <Route path="trust" element={<AdminOnly><AdminTrust /></AdminOnly>} />
      <Route path="privacy" element={<AdminOnly><AdminPrivacy /></AdminOnly>} />
      <Route path="performance" element={<AdminOnly><AdminPerformancePage /></AdminOnly>} />
      <Route path="intelligence" element={<AdminOnly><AdminIntelligencePage /></AdminOnly>} />
      <Route path="community-plans" element={<AdminOnly><AdminCommunityPlansPage /></AdminOnly>} />
    </Route>
  </Routes>
}
