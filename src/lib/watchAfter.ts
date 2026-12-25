/** Paying leaves the app for the provider's page: remember which broadcast to open once that order is paid. */
const key = (order: string) => `vybe:watch-after:${order}`
export const rememberWatch = (order: string, broadcast: string) => { try { localStorage.setItem(key(order), broadcast) } catch { /* the order page still shows the ticket */ } }
export const watchFor = (order: string) => { try { return localStorage.getItem(key(order)) } catch { return null } }
export const forgetWatch = (order: string) => { try { localStorage.removeItem(key(order)) } catch { /* nothing to forget */ } }
