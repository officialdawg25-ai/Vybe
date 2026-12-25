// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { handleBroadcast } from '../_shared/handlers/broadcast.ts'

Deno.serve(req => handleBroadcast(req, { env: Deno.env.toObject(), fetch }))
