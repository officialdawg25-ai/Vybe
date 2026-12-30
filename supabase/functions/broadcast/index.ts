// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { guard } from '../_shared/http.ts'
import { handleBroadcast } from '../_shared/handlers/broadcast.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('broadcast', deps, () => handleBroadcast(req, deps))
})
