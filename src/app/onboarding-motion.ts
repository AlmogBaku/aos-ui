export const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true

/**
 * Settles once `animation` ended, or once it should have: a window out of
 * sight may not run its animations, and onboarding ends all the same.
 */
export async function finished(
  animation: Animation,
  { delay, duration }: { delay: number; duration: number }
) {
  await Promise.race([
    animation.finished.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, delay + duration + 250)),
  ])
}
