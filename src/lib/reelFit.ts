/** Reels framing. 'cover' (fill the screen, trimming the edges) only when the video is portrait and within 30% of the
 *  frame's shape, e.g. a 9:16 clip on a 9:19.5 phone; otherwise 'contain' (the whole picture on black). Never stretched. */
export function reelFit(vw: number, vh: number, fw: number, fh: number): 'cover' | 'contain' {
  if (!vw || !vh || !fw || !fh) return 'cover'
  const v = vw / vh, f = fw / fh
  return v < 0.8 && Math.abs(v - f) / f <= 0.3 ? 'cover' : 'contain'
}
