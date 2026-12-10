import { supabase } from './supabase'
import { callFunction } from './functions'
import { uploadToR2 } from './media'

/** VYBE Trust (migration 85). Credentials are issued only by staff on the server; the app can only ask, add evidence, share and stop sharing. */
export type Scope = 'account' | 'professional' | 'organisation' | 'organiser' | 'achievement' | 'personal_id'
export const SCOPES: { id: Scope; label: string; text: string; example: string; blocked?: string }[] = [
  { id: 'account', label: 'Authentic account', text: 'This account belongs to the person or group it says.', example: 'Links to your other accounts or website that mention this VYBE profile' },
  { id: 'professional', label: 'Professional', text: 'You work in the role you claim.', example: 'A team page, a portfolio, or a reference from someone you work with' },
  { id: 'organisation', label: 'Organisation', text: 'An organisation you own or run is real.', example: 'Company registration details, an official website, a public listing' },
  { id: 'organiser', label: 'Organiser', text: 'You have run events or experiences.', example: 'Past event pages, ticketing listings, press' },
  { id: 'achievement', label: 'Achievement', text: 'An award, qualification or milestone.', example: 'A certificate page or an official announcement' },
  { id: 'personal_id', label: 'Personal ID', text: 'Your legal identity, checked against an ID document.', example: '',
    blocked: 'Needs an identity provider, which VYBE has not connected yet. We don’t collect ID documents ourselves.' },
]
export const scopeLabel = (s: string) => SCOPES.find(x => x.id === s)?.label ?? s
export type State = 'submitted' | 'in_review' | 'more_info' | 'approved' | 'rejected' | 'withdrawn' | 'expired' | 'revoked'
export const STATE_TEXT: Record<State, string> = {
  submitted: 'Waiting for review', in_review: 'Being reviewed', more_info: 'More information needed', approved: 'Approved',
  rejected: 'Not approved', withdrawn: 'Withdrawn', expired: 'Expired', revoked: 'Revoked',
}
export const STEP_TEXT: Record<string, string> = {
  submitted: 'Request sent', evidence_added: 'Evidence added', review_started: 'Review started', more_info_requested: 'More information asked for',
  resubmitted: 'Sent again', approved: 'Approved', rejected: 'Not approved', withdrawn: 'Withdrawn', credential_issued: 'Credential issued',
  credential_shared: 'Shared', share_revoked: 'Sharing stopped', credential_expired: 'Expired', credential_revoked: 'Revoked', evidence_purged: 'Evidence deleted',
}
export type Evidence = { kind: 'link' | 'reference' | 'note' | 'file'; value: string; name?: string }
/** Evidence files (PDF or picture, up to 10 MB) go to VYBE's private storage only; a link is signed for 10 minutes. */
export const EVIDENCE_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp'
export const EVIDENCE_MAX_MB = 10
export const uploadEvidence = (uid: string, file: File) => uploadToR2(uid, file, {}, 'evidence')
export const openEvidence = async (path: string) => (await callFunction<{ url: string }>('media-url', { action: 'evidence', path })).url
export type Request = { id: string; scope: Scope; claim: string; state: State; note: string; submitted_at: string; decided_at: string | null; purge_after: string | null; evidence: Evidence[]; history: { step: string; at: string }[] }
export type Credential = { id: string; scope: Scope; label: string; issued_at: string; expires_at: string; revoked: boolean; valid: boolean }
export type Share = { id: string; credential_id: string; audience: 'person' | 'plan' | 'link'; token: string | null; expires_at: string; revoked: boolean; views: number; target_name: string | null }
export type Mine = { enabled: boolean; passport: boolean; requests: Request[]; credentials: Credential[]; shares: Share[] }

const call = async <T>(fn: string, args: Record<string, unknown> = {}) => {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}
export const myVerification = () => call<Mine>('my_verification')
export const requestVerification = (scope: Scope, claim: string, evidence: Evidence[], org: string | null = null) =>
  call<string>('verification_request', { p_scope: scope, p_claim: claim, p_evidence: evidence, p_org: org })
export const addEvidence = (request: string, e: Evidence) => call<null>('verification_add_evidence', { p_request: request, p_kind: e.kind, p_value: e.value })
export const withdraw = (request: string) => call<null>('verification_withdraw', { p_request: request })
export const share = (credential: string, audience: Share['audience'], target: string | null, days: number) =>
  call<{ id: string; token: string | null }>('passport_share', { p_credential: credential, p_audience: audience, p_target: target, p_days: days })
export const stopSharing = (id: string) => call<null>('passport_revoke', { p_share: id })
export type PassportView = { valid: boolean; reason: string | null; label?: string; scope?: Scope; issued_at?: string; expires_at?: string; shared_until?: string;
  holder?: { id: string; username: string; display_name: string | null; avatar_path: string | null } }
export const viewPassport = (token: string) => call<PassportView>('passport_view', { p_token: token })

/** Personal World (profile_world): only the sections the viewer may see are returned by the server. */
export type Section = 'interests' | 'experiences' | 'contributions' | 'opportunities' | 'credentials' | 'participation'
export type Audience = 'everyone' | 'friends' | 'only_me'
export const SECTIONS: { id: Section; label: string; text: string }[] = [
  { id: 'credentials', label: 'Credentials', text: 'What VYBE has checked about you' },
  { id: 'interests', label: 'Interests', text: 'What you’re into' },
  { id: 'experiences', label: 'Experiences', text: 'Plans you went to' },
  { id: 'contributions', label: 'Contributions', text: 'Communities, plans you hosted, memories you made' },
  { id: 'opportunities', label: 'Opportunities', text: 'Open gigs and calls you posted' },
  { id: 'participation', label: 'Participation', text: 'How many plans, bookings and opportunities you took part in. Counts only, never a score' },
]
export type World = {
  enabled: boolean; mine?: boolean; audiences?: Record<Section, Audience> | null
  credentials?: { id: string; scope: Scope; label: string; issued_at: string; expires_at: string; shared: boolean }[]
  interests?: string[]
  experiences?: { id: string; title: string; starts_at: string; city: string | null; plan_kind: string; cover_path: string | null; recap: string | null }[]
  contributions?: { plans_hosted: number; communities: { id: string; name: string; role: string }[]; memories_made: number }
  opportunities?: { id: string; title: string; kind: string }[]
  shared?: { friends: boolean; mutual_friends: number; communities: number; plans: number }
  can?: { book: boolean; plans: number; opportunities: boolean }
}
export const loadWorld = (user: string) => call<World | null>('profile_world', { p_user: user })
export const setAudience = (section: Section, audience: Audience) => call<null>('set_section_audience', { p_section: section, p_audience: audience })

/** Plain sentences for what two people share. Facts only: no scores. */
export function sharedFacts(s: World['shared'], name: string): string[] {
  if (!s) return []
  const out: string[] = []
  if (s.friends) out.push(`You and ${name} are friends`)
  if (s.mutual_friends) out.push(`${s.mutual_friends} mutual friend${s.mutual_friends === 1 ? '' : 's'}`)
  if (s.plans) out.push(`You both went to ${s.plans} plan${s.plans === 1 ? '' : 's'}`)
  if (s.communities) out.push(`${s.communities} communit${s.communities === 1 ? 'y' : 'ies'} in common`)
  return out
}
