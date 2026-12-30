// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { handleAdminOps } from '../_shared/handlers/adminOps.ts'

Deno.serve(req => handleAdminOps(req, { env: Deno.env.toObject(), fetch }))
