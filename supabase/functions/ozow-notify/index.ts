// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { guard } from '../_shared/http.ts'
import { handleOzowNotify } from '../_shared/handlers/pay.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('ozow-notify', deps, () => handleOzowNotify(req, deps))
})
