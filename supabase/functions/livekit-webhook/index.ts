// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { guard } from '../_shared/http.ts'
import { handleLiveWebhook } from '../_shared/handlers/live.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('livekit-webhook', deps, () => handleLiveWebhook(req, deps))
})
