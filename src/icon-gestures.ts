import { motionAllowed } from "./motion";

/** Longer than any gesture in _icon-gestures.scss. */
const duration = 900;
const playing = new WeakMap<Element, number>();

function play(icon: Element, again: boolean) {
  const pending = playing.get(icon);
  if (pending !== undefined) {
    if (!again) return;
    clearTimeout(pending);
    icon.removeAttribute("data-play");
    // The browser has to see the pause for the gesture to start over.
    void icon.getBoundingClientRect();
  }
  icon.setAttribute("data-play", "");
  playing.set(
    icon,
    window.setTimeout(() => {
      icon.removeAttribute("data-play");
      playing.delete(icon);
    }, duration),
  );
}

function control(target: EventTarget | null) {
  const found =
    target instanceof Element
      ? target.closest(
          "button, a, summary, [role=menuitem], [role=option], mat-expansion-panel-header, mat-radio-button",
        )
      : null;
  return found?.matches(":disabled, [aria-disabled=true]") ? null : found;
}

/**
 * The icon of a control makes the gesture of its action when the pointer
 * arrives and when it is used. The gesture always finishes, even if the pointer
 * has already left, so it never jumps back halfway.
 */
export function listenToIcons() {
  const answer = (target: EventTarget | null, again: boolean) => {
    const found = control(target);
    if (!found || !motionAllowed()) return;
    for (const icon of found.querySelectorAll("nx-icon")) play(icon, again);
  };
  document.addEventListener(
    "pointerover",
    (event) => {
      if (event.pointerType !== "mouse") return;
      const found = control(event.target);
      if (found && !found.contains(event.relatedTarget as Node | null))
        answer(found, false);
    },
    { passive: true },
  );
  document.addEventListener("click", (event) => answer(event.target, true), {
    capture: true,
    passive: true,
  });
}
