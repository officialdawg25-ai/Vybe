// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { handleBrandMedia } from '../_shared/handlers/mediaurl.ts'

Deno.serve(req => handleBrandMedia(req, { env: Deno.env.toObject(), fetch }))
