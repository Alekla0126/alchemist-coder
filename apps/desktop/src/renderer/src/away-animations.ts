/** How often an endless animation moves while you're in another app (instead of 60 times a second). */
export const AWAY_STEP_MS = 500;

/**
 * Endless animations (the working orb, pulses, spinners) cost a frame 60 times a second in this window
 * and in the GPU process even when nothing else changes. While you're in another app they step twice a
 * second instead: still moving, for a thirtieth of the frames. Back in the app they run smoothly again.
 */
export function stepAnimationsWhileAway(doc: Pick<Document, 'getAnimations' | 'hasFocus'> = document, win: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  let held: Animation[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  const hold = () => {
    for (const a of doc.getAnimations()) {
      if (a.playState !== 'running' || a.effect?.getTiming().iterations !== Infinity) continue;
      a.pause();
      held.push(a);
    }
  };
  const step = () => {
    hold();
    // Gone with their element, or ended by a change of style.
    held = held.filter((a) => a.playState === 'paused');
    for (const a of held) a.currentTime = (typeof a.currentTime === 'number' ? a.currentTime : 0) + AWAY_STEP_MS;
  };
  const away = () => {
    if (timer) return;
    hold();
    timer = setInterval(step, AWAY_STEP_MS);
  };
  const back = () => {
    if (timer) clearInterval(timer);
    timer = null;
    for (const a of held) if (a.playState === 'paused') a.play();
    held = [];
  };
  win.addEventListener('blur', away);
  win.addEventListener('focus', back);
  if (!doc.hasFocus()) away();
  return () => {
    back();
    win.removeEventListener('blur', away);
    win.removeEventListener('focus', back);
  };
}
