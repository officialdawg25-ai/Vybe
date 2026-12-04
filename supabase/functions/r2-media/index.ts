// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { handleR2Media } from '../_shared/handlers/r2media.ts'

Deno.serve(req => handleR2Media(req, { env: Deno.env.toObject(), fetch }))
