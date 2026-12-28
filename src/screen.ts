/**
 * The shape of the screen. The game is always played wide: on a touchscreen held
 * upright the whole page is laid on its side, so turning the phone is all it
 * takes, even with rotation locked.
 */

export const view = { width: innerWidth, height: innerHeight, sideways: false };

/** Below this many pixels across the short side it is a phone, and widgets shrink. */
const PHONE = 500;

/** Reads the window again. Call when it changes, or when touch turns on or off. */
export function measureView(touch: boolean): void {
  view.sideways = touch && innerHeight > innerWidth;
  view.width = view.sideways ? innerHeight : innerWidth;
  view.height = view.sideways ? innerWidth : innerHeight;
  const { style } = document.documentElement;
  style.setProperty("--w", `${view.width}px`);
  style.setProperty("--h", `${view.height}px`);
  document.body.classList.toggle("sideways", view.sideways);
  document.body.classList.toggle("phone", touch && view.height < PHONE);
}

/** Where a touch falls along the length of an element, 0 to 1. */
export function shareAlong(rect: DOMRect, e: PointerEvent): number {
  return view.sideways ? (e.clientY - rect.top) / rect.height : (e.clientX - rect.left) / rect.width;
}

const canFullscreen = (): boolean => document.fullscreenEnabled === true;
export const isFullscreen = (): boolean =>
  document.fullscreenElement !== null || matchMedia("(display-mode: fullscreen), (display-mode: standalone)").matches;

/** Returns false where the browser has no fullscreen for pages, such as Safari on an iPhone. */
export async function toggleFullscreen(): Promise<boolean> {
  if (!canFullscreen()) return false;
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return true;
    }
    await document.documentElement.requestFullscreen({ navigationUI: "hide" });
  } catch {
    return false;
  }
  // Only some phones allow this. Without it the page still lies on its side.
  const orientation = screen.orientation as ScreenOrientation & { lock?: (to: string) => Promise<void> };
  await orientation?.lock?.("landscape").catch(() => undefined);
  return true;
}
