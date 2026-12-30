// Supabase Edge Function (Deno): short-lived media URLs for the safety scanner. Logic in ../_shared/handlers/mediaurl.ts.
import { guard } from '../_shared/http.ts'
import { handleMediaScan } from '../_shared/handlers/mediaurl.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('media-scan', deps, () => handleMediaScan(req, deps))
})
