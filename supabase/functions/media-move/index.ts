// Supabase Edge Function (Deno). Automatic copying to Cloudflare (migration 53): called by the database every 5 minutes
// while an admin has it on, with a worker key only the database holds. All logic lives in ../_shared.
import { guard } from '../_shared/http.ts'
import { handleMediaMove } from '../_shared/handlers/mediaurl.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('media-move', deps, () => handleMediaMove(req, deps))
})
