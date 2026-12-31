// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { guard } from '../_shared/http.ts'
import { handleUsernameSignin } from '../_shared/handlers/signin.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('username-signin', deps, () => handleUsernameSignin(req, deps))
})
