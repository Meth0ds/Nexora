/** On a phone, what rises from the bottom goes back down with the finger. */
const phone = matchMedia("(width < 600px)");
const sheets =
  ".cdk-overlay-pane.mat-mdc-dialog-panel:not(.settings-overlay, .report-overlay), .cdk-overlay-pane:has(> .mat-mdc-menu-panel)";
/** The part of the sheet that can be held: its handle and its title. */
const grip = 64;
const enough = 110;

export function followSheets(): () => void {
  let sheet: HTMLElement | null = null;
  let start = 0;
  let began = 0;
  let moved = 0;

  const release = () => {
    if (sheet) {
      sheet.style.transition = "";
      sheet.style.translate = "";
    }
    sheet = null;
    moved = 0;
  };
  const down = (event: TouchEvent) => {
    release();
    if (!phone.matches || event.touches.length !== 1) return;
    const target = event.target as HTMLElement;
    const pane = target.closest<HTMLElement>(sheets);
    const { clientY } = event.touches[0];
    if (
      !pane ||
      clientY - pane.getBoundingClientRect().top > grip ||
      target.closest("button, a, input, textarea, [role=slider]")
    )
      return;
    sheet = pane;
    start = clientY;
    began = event.timeStamp;
  };
  const move = (event: TouchEvent) => {
    if (!sheet) return;
    moved = Math.max(0, event.touches[0].clientY - start);
    if (event.cancelable) event.preventDefault();
    sheet.style.transition = "none";
    sheet.style.translate = `0 ${moved}px`;
  };
  const up = (event: TouchEvent) => {
    if (!sheet) return;
    const speed = moved / Math.max(1, event.timeStamp - began);
    const leave = moved > enough || (moved > 40 && speed > 0.6);
    const backdrop = sheet
      .closest(".cdk-overlay-container")
      ?.querySelectorAll<HTMLElement>(".cdk-overlay-backdrop");
    // The same way out as touching outside: whoever holds unsaved data asks.
    release();
    if (leave && backdrop?.length) backdrop[backdrop.length - 1].click();
  };
  document.addEventListener("touchstart", down, { passive: true });
  document.addEventListener("touchmove", move, { passive: false });
  document.addEventListener("touchend", up);
  document.addEventListener("touchcancel", release);
  return () => {
    release();
    document.removeEventListener("touchstart", down);
    document.removeEventListener("touchmove", move);
    document.removeEventListener("touchend", up);
    document.removeEventListener("touchcancel", release);
  };
}
