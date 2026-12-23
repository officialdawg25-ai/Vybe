import { useEffect, useRef, useState } from 'react'
import { Play, RotateCcw, Upload } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { SOUND_LIST, applySoundSettings, render, type SoundName, type SoundSetting } from '../../lib/sounds'
import { ErrorState, Spinner, errMsg, toast } from '../../ui'

const MAX_KB = 300
const GROUPS = ['Reactions', 'Messages and alerts', 'Calls and recording', 'Highlights'] as const
const blank = (name: SoundName): SoundSetting => ({ name, enabled: true, preset: null, data: null, volume: 100 })
const isDefault = (s: SoundSetting) => s.enabled && !s.preset && !s.data && s.volume === 100

const readDataUrl = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result)); r.onerror = () => reject(new Error('Could not read the file'))
  r.readAsDataURL(f)
})

/** Admin → Sounds: every sound the app makes. Changes apply to everyone the next time they open VYBE. */
export default function AdminSounds() {
  useEffect(() => { document.title = 'Sounds · VYBE admin' }, [])
  const d = useAsync(async () => {
    const { data, error } = await supabase.from('app_sounds').select('name,enabled,preset,data,volume')
    if (error) throw new Error(/app_sounds|PGRST205|42P01/.test(`${error.code} ${error.message}`) ? 'Apply database update 119 to manage sounds.' : error.message)
    const rows = (data ?? []) as SoundSetting[]
    applySoundSettings(rows)
    return new Map(rows.map(r => [r.name, r]))
  }, [])
  const [busy, submit] = useSubmit()

  const save = (s: SoundSetting) => submit(async () => {
    const { error } = isDefault(s)
      ? await supabase.from('app_sounds').delete().eq('name', s.name)
      : await supabase.from('app_sounds').upsert({ ...s, updated_at: new Date().toISOString() }, { onConflict: 'name' })
    if (error) return toast(errMsg(error))
    toast('Saved'); d.reload()
  })

  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  const changed = d.data!.size
  return (
    <div className="stack snd" style={{ gap: 20 }}>
      <header>
        <h1 className="t-title">Sounds</h1>
        <p className="t-support">Choose what VYBE sounds like. {changed ? `${changed} changed from the built-in set.` : 'Everything is on the built-in set.'} Members who switched sounds off in Settings stay silent.</p>
      </header>
      {GROUPS.map(g => (
        <section key={g} className="stack" style={{ gap: 8 }} aria-label={g}>
          <h2 className="t-section">{g}</h2>
          <ul className="snd-list">{SOUND_LIST.filter(x => x.group === g).map(x => (
            <SoundRow key={x.name} name={x.name} label={x.label} when={x.when} saved={d.data!.get(x.name) ?? blank(x.name)} busy={busy} onSave={save} />
          ))}</ul>
        </section>
      ))}
    </div>
  )
}

function SoundRow({ name, label, when, saved, busy, onSave }: { name: SoundName; label: string; when: string; saved: SoundSetting; busy: boolean; onSave: (s: SoundSetting) => void }) {
  const [volume, setVolume] = useState(saved.volume)
  useEffect(() => setVolume(saved.volume), [saved.volume])
  const file = useRef<HTMLInputElement>(null)
  const upload = async (f: File) => {
    if (!f.type.startsWith('audio/')) return toast('Choose an audio file (MP3, WAV, OGG or M4A)')
    if (f.size > MAX_KB * 1024) return toast(`Keep interface sounds under ${MAX_KB} KB (about 2 seconds)`)
    try {
      const data = await readDataUrl(f)
      await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await f.arrayBuffer())   // refuses files that won't play
      onSave({ ...saved, data, preset: null, enabled: true })
    } catch { toast('That file could not be played as audio') }
  }
  const source = saved.data ? 'custom' : saved.preset ?? name
  return (
    <li className={`card snd-row${saved.enabled ? '' : ' off'}`}>
      <div className="row" style={{ gap: 12 }}>
        <button type="button" className="snd-play" aria-label={`Play ${label}`} disabled={!saved.enabled} onClick={() => render(name, { ...saved, volume })}><Play size={18} aria-hidden /></button>
        <span className="grow" style={{ minWidth: 0 }}><span className="t-name">{label}</span><span className="t-meta" style={{ display: 'block' }}>{when}</span></span>
        <label className="switch-row"><input type="checkbox" checked={saved.enabled} disabled={busy} onChange={e => onSave({ ...saved, enabled: e.target.checked })} /> <span>{saved.enabled ? 'On' : 'Off'}</span></label>
      </div>
      {saved.enabled && (
        <div className="snd-controls">
          <label className="snd-field"><span className="t-meta">Sound</span>
            <select className="input sm" value={source} disabled={busy} onChange={e => onSave({ ...saved, data: null, preset: e.target.value === name ? null : e.target.value as SoundName })}>
              {saved.data && <option value="custom">Your clip</option>}
              <option value={name}>Built-in</option>
              {SOUND_LIST.filter(o => o.name !== name).map(o => <option key={o.name} value={o.name}>Like “{o.label}”</option>)}
            </select>
          </label>
          <label className="snd-field"><span className="t-meta">Volume {volume}%</span>
            <input type="range" min={0} max={100} step={5} value={volume} disabled={busy} onChange={e => setVolume(Number(e.target.value))}
              onPointerUp={() => volume !== saved.volume && onSave({ ...saved, volume })} onKeyUp={() => volume !== saved.volume && onSave({ ...saved, volume })} />
          </label>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn sm" disabled={busy} onClick={() => file.current?.click()}><Upload size={14} aria-hidden /> Upload clip</button>
            {!isDefault(saved) && <button type="button" className="btn sm ghost" disabled={busy} onClick={() => onSave(blank(name))}><RotateCcw size={14} aria-hidden /> Reset</button>}
          </div>
          <input ref={file} type="file" accept="audio/*" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
        </div>
      )}
    </li>
  )
}
