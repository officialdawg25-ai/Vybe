// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { handleStreamVideo } from '../_shared/handlers/stream.ts'

Deno.serve(req => handleStreamVideo(req, { env: Deno.env.toObject(), fetch }))
