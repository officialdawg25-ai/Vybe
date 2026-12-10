// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { handleMediaUrl } from '../_shared/handlers/mediaurl.ts'

Deno.serve(req => handleMediaUrl(req, { env: Deno.env.toObject(), fetch }))
