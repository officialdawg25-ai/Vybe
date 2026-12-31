// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { guard } from '../_shared/http.ts'
import { handleMediaUrl } from '../_shared/handlers/mediaurl.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('media-url', deps, () => handleMediaUrl(req, deps))
})
