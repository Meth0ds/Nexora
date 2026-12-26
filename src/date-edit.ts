// The display has eight editable digit positions. Separators are not editable.
const positions = [0, 1, 3, 4, 6, 7, 8, 9] as const;
const emptyMask = "__/__/____";
const maskPattern = /^[0-9_]{2}\/[0-9_]{2}\/[0-9_]{4}$/;

export interface DateEdit {
  value: string;
  caret: number;
}

// Normalize a complete pasted date without interpreting or correcting the day.
// Validation stays with the existing calendar adapter and the form validators.
export function dateDisplay(text: string): string | null {
  const value = text.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (local)
    return `${local[1].padStart(2, "0")}/${local[2].padStart(2, "0")}/${local[3]}`;
  if (/^\d{8}$/.test(value))
    return `${value.slice(0, 2)}/${value.slice(2, 4)}/${value.slice(4)}`;
  return null;
}

function next(caret: number): number {
  return positions.find((position) => position >= caret) ?? 10;
}

function previous(caret: number): number {
  return [...positions].reverse().find((position) => position < caret) ?? 0;
}

export function editDate(
  raw: string,
  start: number,
  end: number,
  key: string,
): DateEdit | null {
  const digit = /^\d$/.test(key);
  const deleting = key === "Backspace" || key === "Delete";
  if (key === "Home" || key === "End")
    return { value: raw, caret: key === "Home" ? 0 : raw.length };
  const moving = key === "ArrowLeft" || key === "ArrowRight";
  if (!digit && !deleting && !moving && key !== "/") return null;
  if (moving && start !== end) return null; // Preserve native selection collapse.
  // Leave free-form, non-mask text editable using native text input.
  // A full selection can always restart numeric entry.
  const full = start === 0 && end === raw.length;
  if (raw && !maskPattern.test(raw) && !full) return null;
  if (raw && !maskPattern.test(raw) && !digit && !deleting) return null;
  if (!raw && !digit) return null;
  if (moving)
    return {
      value: raw,
      caret: key === "ArrowLeft" ? previous(start) : next(start + 1),
    };

  const cells = (full || !raw ? emptyMask : raw).split("");
  const first = next(start);
  if (key === "/") {
    // When typing a one-digit day or month, a separator completes it.
    // After two digits the caret has already jumped past the slash.
    if (first === 1 || first === 4) {
      const leading = first - 1;
      if (cells[first] === "_" && /\d/.test(cells[leading])) {
        cells[first] = cells[leading];
        cells[leading] = "0";
      }
      return { value: cells.join(""), caret: next(first + 1) };
    }
    return { value: raw, caret: first };
  }

  if (start !== end) {
    for (const position of positions)
      if (position >= start && position < end) cells[position] = "_";
  }

  if (digit) {
    if (first === 10) return { value: raw, caret: 10 };
    cells[first] = key;
    return { value: cells.join(""), caret: next(first + 1) };
  }

  const target =
    start !== end ? first : key === "Backspace" ? previous(start) : first;
  if (start === end && target < 10 && !(key === "Backspace" && start === 0))
    cells[target] = "_";
  const value = cells.join("");
  return value === emptyMask
    ? { value: "", caret: 0 }
    : { value, caret: target };
}
