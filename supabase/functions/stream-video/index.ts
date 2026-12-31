// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { guard } from '../_shared/http.ts'
import { handleStreamVideo } from '../_shared/handlers/stream.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('stream-video', deps, () => handleStreamVideo(req, deps))
})
