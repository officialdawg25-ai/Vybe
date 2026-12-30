import { lazy, Suspense } from 'react'
import { PortalBoundary } from './components/PortalBoundary'
import { Navigate, Route, Routes } from 'react-router-dom'
import { RequireAuth } from './auth/AuthProvider'
import { Shell } from './Shell'
import { Spinner } from './ui'
import { useTheme } from './lib/theme'
import { SplashGate } from './brand/Splash'

const Landing = lazy(() => import('./pages/Landing'))
const AuthPages = lazy(() => import('./pages/Auth'))
const Onboarding = lazy(() => import('./pages/Onboarding'))
const Home = lazy(() => import('./pages/Home'))
const Discover = lazy(() => import('./pages/Discover'))
const DiscoverCategory = lazy(() => import('./pages/DiscoverCategory'))
const Search = lazy(() => import('./pages/Search'))
const Friends = lazy(() => import('./pages/Friends'))
const Find = lazy(() => import('./pages/Find'))
const Plans = lazy(() => import('./pages/Plans'))
const PlanDetail = lazy(() => import('./pages/PlanDetail'))
const Broadcast = lazy(() => import('./pages/broadcast'))
const Communities = lazy(() => import('./pages/Communities'))
const CommunityDetail = lazy(() => import('./pages/CommunityDetail'))
const CommunitySpace = lazy(() => import('./pages/CommunitySpace'))
const Messages = lazy(() => import('./pages/Messages'))
const Notifications = lazy(() => import('./pages/Notifications'))
const ProfilePage = lazy(() => import('./pages/ProfilePage'))
const Settings = lazy(() => import('./pages/Settings'))
const PostPage = lazy(() => import('./pages/PostPage'))
const Discussions = lazy(() => import('./pages/Discussions'))
const OrderPage = lazy(() => import('./pages/Orders'))
const PlanCheckout = lazy(() => import('./pages/Checkout').then(m => ({ default: m.PlanCheckout })))
const CheckoutResult = lazy(() => import('./pages/Checkout').then(m => ({ default: m.CheckoutResult })))
const Earnings = lazy(() => import('./pages/Earnings'))
const CreatorHQ = lazy(() => import('./pages/CreatorHQ'))
const Opportunities = lazy(() => import('./pages/Opportunities'))
const Recaps = lazy(() => import('./pages/Recaps'))
const RecapPage = lazy(() => import('./pages/Recaps').then(m => ({ default: m.RecapPage })))
const RecapPlayer = lazy(() => import('./pages/Recaps').then(m => ({ default: m.RecapPlayer })))
const OpportunityPage = lazy(() => import('./pages/Opportunities').then(m => ({ default: m.OpportunityPage })))
const ReleasePage = lazy(() => import('./pages/Release'))
const Book = lazy(() => import('./pages/Book'))
const Bookings = lazy(() => import('./pages/Bookings'))
const BookingPage = lazy(() => import('./pages/BookingPage'))
const Stage = lazy(() => import('./pages/Stage'))
const Receipt = lazy(() => import('./pages/Receipt'))
const MyTickets = lazy(() => import('./pages/MyTickets'))
const Scan = lazy(() => import('./pages/Scan'))
const ScanInvestigation = lazy(() => import('./pages/ScanInvestigation'))
const MediaPage = lazy(() => import('./pages/MediaPage'))
const Reels = lazy(() => import('./pages/Reels'))
const ReelCreate = lazy(() => import('./pages/ReelCreate'))
const Live = lazy(() => import('./pages/Live'))
const LiveRoom = lazy(() => import('./pages/LiveRoom'))
const AdminRoutes = lazy(() => import('./portals/AdminRoutes'))
const OrgPortal = lazy(() => import('./portals/OrgPortal').then(m => ({ default: m.OrgPortal })))
const OrgList = lazy(() => import('./portals/OrgPortal').then(m => ({ default: m.OrgList })))
const OrgDashboard = lazy(() => import('./portals/OrgPortal').then(m => ({ default: m.OrgDashboard })))
const CreatePost = lazy(() => import('./pages/CreatePost'))
const MemoryCreate = lazy(() => import('./pages/MemoryCreate'))
const MemoryViewer = lazy(() => import('./pages/MemoryViewer'))
const Music = lazy(() => import('./pages/Music'))
const EditProfile = lazy(() => import('./pages/profile/EditProfile'))
const ChatSecurity = lazy(() => import('./pages/profile/ChatSecurity'))
const ProfileSettings = lazy(() => import('./pages/profile/ProfileSettings'))
const FollowSettings = lazy(() => import('./pages/profile/ProfileSettings').then(m => ({ default: m.FollowSettings })))
const HighlightsPage = lazy(() => import('./pages/profile/ProfileSettings').then(m => ({ default: m.HighlightsPage })))
const ArchivePage = lazy(() => import('./pages/profile/ProfileSettings').then(m => ({ default: m.ArchivePage })))
const ViewAsPage = lazy(() => import('./pages/profile/ProfileSettings').then(m => ({ default: m.ViewAsPage })))
const ManagePosts = lazy(() => import('./pages/profile/ProfileSettings').then(m => ({ default: m.ManagePosts })))
const ReviewTags = lazy(() => import('./pages/profile/ProfileSettings').then(m => ({ default: m.ReviewTags })))
const PrivacyCenter = lazy(() => import('./pages/profile/ProfileSettings').then(m => ({ default: m.PrivacyCenter })))
const VerifiedPage = lazy(() => import('./pages/profile/Verified'))
const TrustCentre = lazy(() => import('./pages/profile/TrustCentre'))
const WorldPrivacy = lazy(() => import('./pages/profile/WorldPrivacy'))
const PassportPage = lazy(() => import('./pages/Passport'))
const Boost = lazy(() => import('./pages/Boost'))
const BoostPost = lazy(() => import('./pages/BoostPost'))
const BookingsList = lazy(() => import('./pages/bookings/List'))
const BookingRequest = lazy(() => import('./pages/bookings/Request'))
const BookingDetail = lazy(() => import('./pages/bookings/Detail'))
const People = lazy(() => import('./pages/People'))
const Legal = lazy(() => import('./pages/Legal'))
import ConsentGate from './components/ConsentGate'
const Guidelines = lazy(() => import('./pages/Guidelines'))
const Download = lazy(() => import('./pages/Download'))

const OrgPage = lazy(() => import('./pages/OrgPage'))
const ArtistMusic = lazy(() => import('./pages/ArtistMusic'))

/** VYBE INDUSTRY now lives in Discover → Opportunities; old links (and their tabs) still land in the right place. */
function IndustryRedirect() {
  const tab = new URLSearchParams(window.location.search).get('tab')
  return <Navigate to={`/app/discover/opportunities?tab=${tab === 'applications' ? 'applications' : tab === 'opportunities' ? 'explore' : 'people'}`} replace />
}

export function App() {
  useTheme()
  return (
    <PortalBoundary area="VYBE">
    <Suspense fallback={<Spinner />}>
      <SplashGate />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/signin" element={<AuthPages mode="signin" />} />
        <Route path="/signup" element={<AuthPages mode="signup" />} />
        <Route path="/privacy" element={<Legal doc="privacy" />} />
        <Route path="/terms" element={<Legal doc="terms" />} />
        <Route path="/legal" element={<Legal />} />
        <Route path="/legal/:doc" element={<Legal />} />
        <Route path="/guidelines" element={<Guidelines />} />
        <Route path="/download" element={<Download />} />
        <Route path="/forgot" element={<AuthPages mode="forgot" />} />
        <Route path="/reset" element={<AuthPages mode="reset" />} />
        {/* Full-screen experiences render outside the app shell (no header or tab bar). */}
        <Route path="/app/onboarding" element={<RequireAuth><Onboarding /></RequireAuth>} />
        <Route path="/app/create" element={<RequireAuth><CreatePost /></RequireAuth>} />
        <Route path="/app/reels/new" element={<RequireAuth><ReelCreate /></RequireAuth>} />
        <Route path="/app/people" element={<RequireAuth><People /></RequireAuth>} />
        <Route path="/app/memories/new" element={<RequireAuth><MemoryCreate /></RequireAuth>} />
        <Route path="/app/memories/:authorId" element={<RequireAuth><MemoryViewer /></RequireAuth>} />
        <Route path="/app" element={<PortalBoundary area="VYBE"><RequireAuth><Shell /></RequireAuth></PortalBoundary>}>
          <Route index element={<Home />} />
          <Route path="discover" element={<Discover />} />
          <Route path="discover/c/:id" element={<DiscoverCategory />} />
          <Route path="discover/opportunities" element={<Opportunities />} />
          <Route path="discover/opportunities/:id" element={<OpportunityPage />} />
          <Route path="search" element={<Search />} />
          <Route path="friends" element={<Friends />} />
          <Route path="find" element={<Find />} />
          <Route path="plans" element={<Plans />} />
          <Route path="plans/:id" element={<PlanDetail />} />
          <Route path="broadcast/*" element={<Broadcast />} />
          <Route path="pages/:slug" element={<OrgPage />} />
          <Route path="music" element={<ConsentGate docs={['music']} source="music" title="VYBE music" intro="The music library and the VYBE music player have their own terms: how you may listen to and use songs, and what you may upload."><Music /></ConsentGate>} />
          <Route path="music/r/:id" element={<ConsentGate docs={['music']} source="player" title="VYBE music" intro="The music library and the VYBE music player have their own terms: how you may listen to and use songs, and what you may upload."><ReleasePage /></ConsentGate>} />
          <Route path="book/:username" element={<Book />} />
          <Route path="bookings" element={<Bookings />} />
          <Route path="bookings/:id" element={<BookingPage />} />
          <Route path="stage" element={<Navigate to="/app/reels?feed=stage" replace />} />
          <Route path="stage/:id" element={<Stage />} />
          <Route path="profile/edit" element={<EditProfile />} />
          <Route path="profile/settings" element={<ProfileSettings />} />
          <Route path="profile/settings/follow" element={<FollowSettings />} />
          <Route path="profile/settings/highlights" element={<HighlightsPage />} />
          <Route path="profile/settings/archive" element={<ArchivePage />} />
          <Route path="profile/settings/view-as" element={<ViewAsPage />} />
          <Route path="profile/settings/posts" element={<ManagePosts />} />
          <Route path="profile/settings/tags" element={<ReviewTags />} />
          <Route path="profile/settings/privacy" element={<PrivacyCenter />} />
          <Route path="profile/settings/verified" element={<VerifiedPage />} />
          <Route path="artist-bookings" element={<BookingsList />} />
          <Route path="artist-bookings/:id" element={<BookingDetail />} />
          <Route path="book-artist/:slug" element={<BookingRequest />} />
          <Route path="profile/settings/trust" element={<TrustCentre />} />
          <Route path="profile/settings/world" element={<WorldPrivacy />} />
          <Route path="passport/:token" element={<PassportPage />} />
          <Route path="boost" element={<Boost />} />
          <Route path="boost/:postId" element={<BoostPost />} />
          <Route path="communities" element={<Communities />} />
          <Route path="communities/:id" element={<CommunityDetail />} />
          <Route path="communities/:id/spaces/:spaceId" element={<CommunitySpace />} />
          <Route path="messages" element={<Messages />} />
          <Route path="messages/:id" element={<Messages />} />
          <Route path="notifications" element={<Notifications />} />
          <Route path="posts/:id" element={<PostPage />} />
          <Route path="discussions" element={<Discussions />} />
          <Route path="u/:username" element={<ProfilePage />} />
          <Route path="u/:username/music" element={<ArtistMusic />} />
          <Route path="settings" element={<Settings />} />
          <Route path="settings/chat-security" element={<ChatSecurity />} />
          <Route path="live" element={<Live />} />
          <Route path="live/:id" element={<LiveRoom />} />
          <Route path="live/:id/host" element={<LiveRoom host />} />
          <Route path="tickets" element={<MyTickets />} />
          <Route path="scan/:eventId" element={<Scan />} />
          <Route path="scans/:eventId" element={<ScanInvestigation />} />
          <Route path="media" element={<MediaPage />} />
          <Route path="reels" element={<Reels key="reels" />} />
          <Route path="recaps" element={<Recaps />} />
          <Route path="recaps/:key" element={<RecapPage />} />
          <Route path="recaps/:key/play" element={<RecapPlayer />} />
          <Route path="videos" element={<Reels key="videos" mode="videos" />} />
          <Route path="orders/:id" element={<OrderPage />} />
          <Route path="checkout/plan/:kind/:id" element={<PlanCheckout />} />
          <Route path="checkout/:id" element={<CheckoutResult />} />
          <Route path="orders/:id/receipt" element={<Receipt />} />
          <Route path="earnings" element={<Earnings />} />
          <Route path="hq" element={<CreatorHQ />} />
          <Route path="industry" element={<IndustryRedirect />} />
          <Route path="organizations" element={<Navigate to="/org" replace />} />
          <Route path="admin" element={<Navigate to="/admin" replace />} />
        </Route>
        {/* Separate portals: platform admin (/admin) and organizations (/org); the user portal stays at /app. */}
        <Route path="/admin/*" element={<PortalBoundary area="The admin portal"><Suspense fallback={<Spinner />}><RequireAuth><AdminRoutes /></RequireAuth></Suspense></PortalBoundary>} />
        <Route path="/org" element={<PortalBoundary area="The organisation portal"><Suspense fallback={<Spinner />}><RequireAuth><OrgPortal /></RequireAuth></Suspense></PortalBoundary>}>
          <Route index element={<OrgList />} />
          <Route path=":slug" element={<OrgDashboard />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
    </PortalBoundary>
  )
}
