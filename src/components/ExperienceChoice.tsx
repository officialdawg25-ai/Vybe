import { Check } from 'lucide-react'
import { MODES, type Mode } from '../lib/experience'

/** "How do you mainly want to use VYBE?": a preference that can be changed at any time, never a permission. */
export function ExperienceChoice({ value, onChange, labelledBy, disabled = false }: { value: Mode | null; onChange: (m: Mode) => void; labelledBy: string; disabled?: boolean }) {
  return (
    <div className="choices" role="radiogroup" aria-labelledby={labelledBy}>{MODES.map(([id, label, hint]) => (
      <button key={id} type="button" role="radio" disabled={disabled} aria-checked={value === id} className={`choice${value === id ? ' on' : ''}`} onClick={() => onChange(id)}>
        <span className="t-name">{label}</span><span className="t-meta">{hint}</span>{value === id && <Check size={18} aria-hidden className="choice-check" />}</button>))}</div>
  )
}
