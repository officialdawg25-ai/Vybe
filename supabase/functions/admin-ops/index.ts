// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { guard } from '../_shared/http.ts'
import { handleAdminOps } from '../_shared/handlers/adminOps.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('admin-ops', deps, () => handleAdminOps(req, deps))
})
