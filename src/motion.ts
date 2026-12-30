import { afterNextRender, type Injector } from "@angular/core";

// Material 3 "emphasized decelerate": quick start, long and soft landing.
const EASE = "cubic-bezier(0.05, 0.7, 0.1, 1)";

export function motionAllowed() {
  return !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Runs a change and lets each surviving element travel to its new place. */
export function reflow(
  elements: () => HTMLElement[],
  change: () => void,
  injector: Injector,
) {
  if (!motionAllowed()) return change();
  const before = new Map(
    elements().map((element) => [element, element.getBoundingClientRect()]),
  );
  change();
  afterNextRender(
    () => {
      for (const element of elements()) {
        const from = before.get(element);
        const to = element.getBoundingClientRect();
        if (!from)
          element.animate(
            { opacity: [0, 1], transform: ["scale(0.92)", "none"] },
            { duration: 260, easing: EASE },
          );
        else if (from.x !== to.x || from.y !== to.y)
          element.animate(
            {
              transform: [
                `translate(${from.x - to.x}px, ${from.y - to.y}px)`,
                "none",
              ],
            },
            { duration: 320, easing: EASE },
          );
      }
    },
    { injector },
  );
}

/** Leaves a fading picture of an element that is about to be removed. */
export function dissolve(element: HTMLElement) {
  if (!motionAllowed() || !element.parentElement) return;
  const ghost = element.cloneNode(true) as HTMLElement;
  const values = element.querySelectorAll("input");
  ghost.querySelectorAll("input").forEach((input, index) => {
    input.value = values[index].value;
  });
  for (const child of ghost.querySelectorAll("[id]"))
    child.removeAttribute("id");
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    position: "absolute",
    left: `${element.offsetLeft}px`,
    top: `${element.offsetTop}px`,
    width: `${element.offsetWidth}px`,
    pointerEvents: "none",
  });
  element.parentElement.append(ghost);
  ghost.animate(
    { opacity: [1, 0], transform: ["none", "scale(0.92)"] },
    { duration: 160, easing: "ease-in", fill: "forwards" },
  ).onfinish = () => ghost.remove();
}

/** Turns the old outline of a panel into the outline of its replacement. */
export function morph(
  panel: () => HTMLElement | null,
  change: () => void,
  injector: Injector,
) {
  const previous = panel();
  if (!previous || !motionAllowed()) return change();
  const outline = (element: HTMLElement) => ({
    height: `${element.offsetHeight}px`,
    marginInlineEnd: getComputedStyle(element).marginInlineEnd,
    overflow: "clip",
  });
  const from = outline(previous);
  change();
  afterNextRender(
    () => {
      const next = panel();
      if (!next) return;
      const to = outline(next);
      if (
        from.height !== to.height ||
        from.marginInlineEnd !== to.marginInlineEnd
      )
        next.animate([from, to], { duration: 360, easing: EASE });
    },
    { injector },
  );
}

/** Opens a dialog out of the row it describes, instead of from nowhere. */
export function emerge(dialogId: string, row: DOMRect) {
  const surface = document
    .getElementById(dialogId)
    ?.querySelector<HTMLElement>(".mat-mdc-dialog-surface");
  if (!surface) return;
  const to = surface.getBoundingClientRect();
  const hidden = Math.max(0, to.height - row.height);
  const radius = getComputedStyle(surface).borderRadius;
  surface.animate(
    {
      transform: [`translateY(${row.top - to.top}px)`, "none"],
      clipPath: [
        `inset(0 0 ${hidden}px 0 round 10px)`,
        `inset(0 0 0 0 round ${radius})`,
      ],
    },
    { duration: 320, easing: "cubic-bezier(0.3, 0, 0, 1)" },
  );
}
