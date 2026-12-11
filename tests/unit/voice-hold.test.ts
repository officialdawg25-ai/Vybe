import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A tiny stand-in for the page: media elements that play and pause, and capture-phase 'play' listeners on the document.
type Fn = (e: Event) => void
class Media {
  paused = true; ended = false; isConnected = true; dataset: Record<string, string> = {}
  private on = new Map<string, Set<Fn>>()
  constructor(public tagName: 'VIDEO' | 'AUDIO') {}
  play = vi.fn(async () => { this.paused = false; const e = { target: this } as unknown as Event; this.on.get('play')?.forEach(f => f(e)); docListeners.forEach(f => f(e)) })
  pause = vi.fn(() => { this.paused = true })
  addEventListener(t: string, f: Fn) { if (!this.on.has(t)) this.on.set(t, new Set()); this.on.get(t)!.add(f) }
  removeEventListener(t: string, f: Fn) { this.on.get(t)?.delete(f) }
}
const page: Media[] = []
const docListeners = new Set<Fn>()
beforeAll(() => {
  ;(globalThis as unknown as { document: unknown }).document = {
    hidden: false,
    querySelectorAll: (sel: string) => (sel === '[data-foreground]' ? page.filter(m => m.dataset.foreground !== undefined) : page),
    addEventListener: (t: string, f: Fn) => { if (t === 'play') docListeners.add(f) },
    removeEventListener: (t: string, f: Fn) => { if (t === 'play') docListeners.delete(f) },
  }
})
afterEach(() => { page.length = 0 })

const load = () => import('../../src/lib/syncAudio')

describe('recording a voice note silences the app, then carries on', () => {
  it('pauses what is playing and resumes exactly that when the hold ends', async () => {
    const { holdMedia, _mediaHeld } = await load()
    const playingVideo = new Media('VIDEO'); await playingVideo.play()
    const stoppedVideo = new Media('VIDEO')
    const music = new Media('AUDIO'); await music.play()
    page.push(playingVideo, stoppedVideo, music)
    const release = holdMedia()
    expect(_mediaHeld()).toBe(true)
    expect(playingVideo.paused && music.paused).toBe(true)
    release()
    expect(_mediaHeld()).toBe(false)
    expect(playingVideo.paused).toBe(false)
    expect(music.paused).toBe(false)
    expect(stoppedVideo.play).not.toHaveBeenCalled()      // never started something that was not playing
  })

  it('anything that starts while recording (a feed video scrolling into view) is paused at once', async () => {
    const { holdMedia } = await load()
    const v = new Media('VIDEO'); page.push(v)
    const release = holdMedia()
    await v.play()
    expect(v.paused).toBe(true)
    release()
    expect(v.paused).toBe(false)                          // it had wanted to play: it plays once the note is done
  })

  it("leaves the member's own recording preview alone", async () => {
    const { holdMedia } = await load()
    const own = new Media('AUDIO'); own.dataset.ownRecording = ''; page.push(own)
    const release = holdMedia()
    await own.play()
    expect(own.paused).toBe(false)
    release()
  })

  it('songs outside the page follow their video, and media that left the page is not restarted', async () => {
    const { holdMedia, trackAudio } = await load()
    const song = new Media('AUDIO'); song.isConnected = false; trackAudio(song as unknown as HTMLMediaElement); await song.play()
    const gone = new Media('VIDEO'); await gone.play(); page.push(gone)
    const release = holdMedia()
    expect(song.paused).toBe(true)
    gone.isConnected = false
    song.play.mockClear(); gone.play.mockClear()
    release()
    expect(song.play).not.toHaveBeenCalled()
    expect(gone.play).not.toHaveBeenCalled()
  })

  it('holds nest: the app stays quiet until the last one ends; ending twice is harmless', async () => {
    const { holdMedia } = await load()
    const v = new Media('VIDEO'); await v.play(); page.push(v)
    const a = holdMedia(), b = holdMedia()
    a(); a()
    expect(v.paused).toBe(true)
    b()
    expect(v.paused).toBe(false)
  })
})

describe('voice recorder choice', () => {
  it('records without call-style echo cancellation (what puts a phone into call mode)', async () => {
    const { recordingMic, VOICE_BITRATE, nativeRecorder } = await import('../../src/lib/voiceRec')
    expect(recordingMic.echoCancellation).toBe(false)
    expect(recordingMic.channelCount).toBe(1)
    expect(VOICE_BITRATE).toBeGreaterThanOrEqual(128_000)
    expect(nativeRecorder()).toBe(false)                    // not in the Android app here
  })
})

describe('listening to a voice note pauses the video, then it carries on', () => {
  /** A note element that reports pause and ended like a real one, and querySelectorAll('[data-foreground]') sees. */
  class Note extends Media {
    muted = false
    constructor() { super('AUDIO'); this.dataset.foreground = '' }
    pause = vi.fn(() => { const was = !this.paused; this.paused = true; if (was) this.fire('pause') })
    end() { this.paused = true; this.ended = true; this.fire('ended') }
    fire(t: string) { const e = { target: this } as unknown as Event; (this as unknown as { on: Map<string, Set<Fn>> }).on.get(t)?.forEach(f => f(e)) }
  }
  it('holds the feed video while the note plays and resumes it when the note ends', async () => {
    const { foregroundMedia, _mediaHeld } = await load()
    const video = new Media('VIDEO'); await video.play()
    const note = new Note()
    page.push(video, note as unknown as Media)
    const off = foregroundMedia(note as unknown as HTMLMediaElement)
    await note.play()
    expect(_mediaHeld()).toBe(true)
    expect(video.paused).toBe(true)
    expect(note.paused).toBe(false)                         // the note itself is never silenced by its own hold
    await video.play()                                      // the feed tries to start it again meanwhile (scrolling)
    expect(video.paused).toBe(true)
    note.end()
    expect(_mediaHeld()).toBe(false)
    expect(video.paused).toBe(false)                        // carries on when the note is done
    off()
  })
  it('a deliberate pause of the note also lets the video carry on, and playing again holds it again', async () => {
    const { foregroundMedia, _mediaHeld } = await load()
    const video = new Media('VIDEO'); await video.play()
    const note = new Note()
    page.push(video, note as unknown as Media)
    const off = foregroundMedia(note as unknown as HTMLMediaElement)
    await note.play(); note.pause()
    expect(_mediaHeld()).toBe(false); expect(video.paused).toBe(false)
    await note.play()
    expect(video.paused).toBe(true)
    off()                                                   // the note goes away (comment closed): the hold ends too
    expect(_mediaHeld()).toBe(false); expect(video.paused).toBe(false)
  })
  it('only one note plays at a time', async () => {
    const { foregroundMedia } = await load()
    const a = new Note(), b = new Note()
    page.push(a as unknown as Media, b as unknown as Media)
    const offA = foregroundMedia(a as unknown as HTMLMediaElement), offB = foregroundMedia(b as unknown as HTMLMediaElement)
    await a.play(); await b.play()
    expect(a.paused).toBe(true); expect(b.paused).toBe(false)
    offA(); offB()
  })
})
