import { iconPaths } from "./material-icons";

/**
 * Contours of each icon that move together. A hole always goes with the shape
 * it cuts, so at rest the drawing is exactly the original one.
 */
const groups: Record<string, number[][]> = {
  bell: [[0, 2], [1]],
  keyboard: [[0, 1], [3, 4, 5, 6, 7], [8, 9, 10, 11, 12], [2]],
  palette: [[0, 1], [2], [3], [4], [5]],
  error: [
    [2, 3],
    [0, 1],
  ],
  dashboard: [[0], [1], [2], [3]],
  chart: [[0], [1], [2]],
  calendar: [[0, 1], [2]],
  menu: [[0], [1], [2]],
  filter: [[2], [1], [0]],
  view: [[0, 1, 2], [3], [4], [5]],
  print: [[1, 2, 3, 4, 5], [0]],
  more: [[0], [1], [2]],
  copy: [[2], [0, 1]],
  reorder: [[0], [1]],
  insertAbove: [[0, 1], [2]],
  grip: [
    [4, 5],
    [2, 3],
    [0, 1],
  ],
  book: [[3, 4, 5, 6], [0], [2], [1]],
  history: [[0], [1]],
  shield: [[1, 2, 3], [0]],
  file: [[2, 3, 4], [1], [0]],
};
/** Drawings whose pieces are fused in the original contour. */
const redrawn: Record<string, string[]> = {
  trash: [
    "M280-120q-33 0-56.5-23.5T200-200v-520h560v520q0 33-23.5 56.5T680-120H280ZM680-720H280v520h400v-520ZM360-280h80v-360h-80v360ZM520-280h80v-360h-80v360Z",
    "M160-720v-80h200v-40h240v40h200v80H160Z",
  ],
  lock: [
    "M240-80q-33 0-56.5-23.5T160-160v-400q0-33 23.5-56.5T240-640h480q33 0 56.5 23.5T800-560v400q0 33-23.5 56.5T720-80H240ZM240-160h480v-400H240v400ZM480-280q33 0 56.5-23.5T560-360q0-33-23.5-56.5T480-440q-33 0-56.5 23.5T400-360q0 33 23.5 56.5T480-280Z",
    "M280-560v-160q0-83 58.5-141.5T480-920q83 0 141.5 58.5T680-720v160h-80v-160q0-50-35-85t-85-35q-50 0-85 35t-35 85v160h-80Z",
  ],
};

/** Rewrites every contour from its own absolute start, so it can stand alone. */
export function contours(path: string): string[] {
  let x = 0;
  let y = 0;
  return path.split(/(?=m)/i).map((contour) => {
    const [start, first, second] = /^m\s*(-?[\d.]+)[\s,]*(-?[\d.]+)/i.exec(
      contour,
    )!;
    const relative = contour[0] === "m";
    x = Number(first) + (relative ? x : 0);
    y = Number(second) + (relative ? y : 0);
    const rest = contour.slice(start.length);
    // Pairs that follow a relative start are relative lines.
    const line = relative && /^[\s,\d.-]/.test(rest) ? "l" : "";
    return `M${x} ${y}${line}${rest}`;
  });
}

const ready = new Map<string, string[]>();

export function iconParts(name: string): string[] {
  const path = iconPaths[name];
  if (!path) return iconParts("book");
  let parts = ready.get(name);
  if (!parts) {
    const pieces = groups[name] && contours(path);
    parts =
      redrawn[name] ??
      (pieces
        ? groups[name].map((group) => group.map((i) => pieces[i]).join(""))
        : [path]);
    ready.set(name, parts);
  }
  return parts;
}
