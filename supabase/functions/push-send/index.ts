// Supabase Edge Function (Deno). Logic lives in ../_shared/handlers/push.ts (unit-tested in Node).
import { guard } from '../_shared/http.ts'
import { handlePushSend } from '../_shared/handlers/push.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('push-send', deps, () => handlePushSend(req, deps))
})
