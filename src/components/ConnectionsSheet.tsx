import { Link } from 'react-router-dom'
import { Lock } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAsync } from '../lib/hooks'
import { isMissingSchema } from '../lib/tickets'
import { Avatar, Empty, ErrorState, Sheet, Spinner } from '../ui'
import { NameTick } from './VerifiedBadge'
import { FollowButton } from './discover/FollowButton'

type Kind = 'followers' | 'following' | 'friends'
interface Person { id: string; kind?: 'person' | 'page'; username: string; display_name: string; avatar_path: string | null; verified_until: string | null; i_follow: boolean }

/** The people behind the Followers / Following counts on a profile. The database applies the owner's privacy choice. */
export function ConnectionsSheet({ userId, name, kind, me, onClose, onKind }: { userId: string; name: string; kind: Kind; me: string | null; onClose: () => void; onKind?: (k: Kind) => void }) {
  const list = useAsync(async () => {
    const { data, error } = await supabase.rpc('profile_connections', { p_user: userId, p_kind: kind, p_limit: 100, p_offset: 0 })
    if (error) { if (isMissingSchema(error)) return 'old' as const; throw error }
    return (data as Person[] | null) ?? ('private' as const)
  }, [userId, kind])
  const title = kind === 'followers' ? 'Followers' : kind === 'friends' ? 'Friends' : 'Following'
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="conn">
        {onKind && <div className="pid-kind" role="group" aria-label="List">
          {(['followers', 'following', 'friends'] as const).map(k => <button key={k} type="button" className={`btn sm${k === kind ? ' primary' : ''}`} aria-pressed={k === kind} onClick={() => onKind(k)}>{k === 'followers' ? 'Followers' : k === 'friends' ? 'Friends' : 'Following'}</button>)}
        </div>}
        {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} />
          : list.data === 'private' ? <Empty title={`${name} keeps this private`}><Lock size={18} aria-hidden /> Only the people they choose can see who follows them and who they follow.</Empty>
          : list.data === 'old' ? <p className="notice" role="status">This list needs the latest VYBE update on the server.</p>
          : !list.data?.length ? <Empty title={kind === 'followers' ? 'No followers yet' : kind === 'friends' ? 'No friends yet' : 'Not following anyone yet'}>{kind === 'followers' ? `When people follow ${name}, they show up here.` : kind === 'friends' ? `${name}’s friends show up here.` : `People and pages ${name} follows show up here.`}</Empty>
          : <ul className="conn-list">{list.data.map(p => (
            <li key={p.id} className="conn-row">
              <Link to={p.kind === 'page' ? `/app/pages/${p.username}` : `/app/u/${p.username}`} className="conn-who" onClick={onClose}>
                <Avatar size="sm" path={p.avatar_path} uid={p.id} name={p.display_name || p.username} />
                <span className="grow"><span className="t-name clamp-1"><NameTick name={p.display_name || p.username} profile={p} size={14} /></span><span className="t-meta clamp-1">{p.kind === 'page' ? 'Page' : `@${p.username}`}</span></span>
              </Link>
              {p.id !== me && <FollowButton type={p.kind === 'page' ? 'organization' : 'profile'} id={p.id} following={p.i_follow} size="sm" label={p.display_name || p.username} />}
            </li>))}</ul>}
      </div>
    </Sheet>
  )
}
