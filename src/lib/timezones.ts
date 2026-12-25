/** Words people type that aren't in a zone's own name: countries and big cities that share another city's clock. */
const ALSO: Record<string, string> = {
  'Africa/Johannesburg': 'south africa pretoria cape town durban polokwane bloemfontein sast', 'Africa/Lagos': 'nigeria abuja', 'Africa/Nairobi': 'kenya',
  'Africa/Accra': 'ghana', 'Africa/Gaborone': 'botswana', 'Africa/Maputo': 'mozambique', 'Africa/Harare': 'zimbabwe', 'Africa/Windhoek': 'namibia',
  'Africa/Maseru': 'lesotho', 'Africa/Mbabane': 'eswatini swaziland', 'Africa/Lusaka': 'zambia', 'Africa/Dar_es_Salaam': 'tanzania', 'Africa/Kampala': 'uganda',
  'Africa/Cairo': 'egypt', 'Africa/Kigali': 'rwanda', 'Africa/Luanda': 'angola', 'Africa/Kinshasa': 'congo drc', 'Europe/London': 'uk united kingdom england britain',
  'America/New_York': 'usa united states eastern', 'America/Los_Angeles': 'usa united states pacific california', 'Asia/Dubai': 'uae united arab emirates',
  'Asia/Kolkata': 'india mumbai delhi', 'Asia/Calcutta': 'india mumbai delhi', 'Asia/Shanghai': 'china beijing', 'Europe/Paris': 'france', 'Europe/Berlin': 'germany',
}

export const cityOf = (z: string) => z.split('/').slice(1).join(' · ').replace(/_/g, ' ') || z

const part = (z: string, o: Intl.DateTimeFormatOptions) => {
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: z, ...o }).formatToParts(new Date()) } catch { return [] }
}
export const offsetOf = (z: string) => part(z, { timeZoneName: 'shortOffset' }).find(p => p.type === 'timeZoneName')?.value ?? ''
export const timeIn = (z: string) => part(z, { hour: '2-digit', minute: '2-digit', hour12: false }).filter(p => p.type !== 'literal').map(p => p.value).join(':')

export function matchZones(zones: string[], q: string) {
  const words = q.toLowerCase().replace(/[_/]/g, ' ').split(/\s+/).filter(Boolean)
  if (!words.length) return zones
  return zones.filter(z => { const hay = `${z.replace(/[_/]/g, ' ')} ${ALSO[z] ?? ''}`.toLowerCase(); return words.every(w => hay.includes(w)) })
}
