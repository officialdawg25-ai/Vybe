import { describe, expect, it } from 'vitest'
import { generateIdentity, linkCode, linkKeyPair, openFromDevice, openOnDevice, publicFromPkcs8, sealForDevice, sealOnDevice } from '../../src/lib/e2ee'

const UID = 'aaaaaaaa-0000-4000-8000-000000000001', LINK = 'bbbbbbbb-0000-4000-8000-000000000002'

describe('linking a new device without a passphrase', () => {
  it('the key sealed for a new device opens only there, for that request and member', async () => {
    const id = await generateIdentity()
    const dev = await linkKeyPair()
    const sealed = await sealForDevice(id.pkcs8, dev.publicKey, LINK, UID)
    const out = await openFromDevice(sealed, dev.privateKey, LINK, UID)
    expect(await publicFromPkcs8(out)).toBe(id.publicKey)
    // Another device's key, another request or another member cannot open it.
    const other = await linkKeyPair()
    await expect(openFromDevice(sealed, other.privateKey, LINK, UID)).rejects.toThrow()
    await expect(openFromDevice(sealed, dev.privateKey, 'cccccccc-0000-4000-8000-000000000003', UID)).rejects.toThrow()
    await expect(openFromDevice(sealed, dev.privateKey, LINK, 'dddddddd-0000-4000-8000-000000000004')).rejects.toThrow()
    // The sealed payload never contains the key in the clear.
    expect(sealed.includes(Buffer.from(id.pkcs8).toString('base64').slice(0, 40))).toBe(false)
  })
  it('the new device key cannot be read out', async () => {
    const dev = await linkKeyPair()
    expect(dev.privateKey.extractable).toBe(false)
    await expect(crypto.subtle.exportKey('pkcs8', dev.privateKey)).rejects.toThrow()
  })
  it('both devices show the same six-digit code, different for another device', async () => {
    const a = await linkKeyPair(), b = await linkKeyPair()
    const code = await linkCode(a.publicKey)
    expect(code).toMatch(/^\d{3} \d{3}$/)
    expect(await linkCode(a.publicKey)).toBe(code)
    expect(await linkCode(b.publicKey)).not.toBe(code)
  })
  it('the copy kept on this device opens with its own non-extractable key', async () => {
    const id = await generateIdentity()
    const s = await sealOnDevice(id.pkcs8)
    expect(s.k.extractable).toBe(false)
    expect(await publicFromPkcs8(await openOnDevice(s))).toBe(id.publicKey)
    const t = await sealOnDevice(id.pkcs8)
    await expect(openOnDevice({ ...s, k: t.k })).rejects.toThrow()
  })
})
