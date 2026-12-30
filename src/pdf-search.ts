/** The part of a PDF.js text item that searching needs. */
export interface TextRun {
  str: string;
  transform: number[];
  width: number;
}
export interface PageIndex {
  page: number;
  /** Folded text of the whole page, in reading order. */
  text: string;
  /** For each folded character, the run it comes from and its place in it. */
  run: number[];
  offset: number[];
  /** Top left corner of each run, as a fraction of the sheet. */
  places: { x: number; y: number }[];
}
export interface Hit {
  page: number;
  x: number;
  y: number;
  parts: { run: number; from: number; to: number }[];
}

/**
 * Reduces a text to what a person means by it: accents, capitals, the kind of
 * space or minus sign and the thousands separator make no difference.
 */
function fold(source: string) {
  let text = "";
  const at: number[] = [];
  for (let i = 0; i < source.length; i++) {
    let value = source[i];
    if (/\s/.test(value)) {
      if (!text || text.endsWith(" ")) continue;
      value = " ";
    } else if (/[\u2010-\u2015\u2212]/.test(value)) value = "-";
    else if (value === "\u00ad") continue;
    else if (
      value === "." &&
      /\d/.test(source[i - 1] ?? "") &&
      /^\d{3}(?!\d)/.test(source.slice(i + 1, i + 5))
    )
      continue;
    else value = value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    for (const unit of value.split("")) {
      text += unit;
      at.push(i);
    }
  }
  return { text, at };
}

export function indexPage(
  page: number,
  runs: readonly TextRun[],
  sheet: { width: number; height: number },
): PageIndex {
  let source = "";
  const run: number[] = [];
  const offset: number[] = [];
  runs.forEach(({ str, transform }, index) => {
    const previous = runs[index - 1];
    // A word may be drawn in several runs. Only a real gap separates words.
    const joined =
      previous &&
      Math.abs(previous.transform[5] - transform[5]) < 1 &&
      Math.abs(previous.transform[4] + previous.width - transform[4]) < 1;
    if (previous && !joined) {
      source += " ";
      run.push(index);
      offset.push(0);
    }
    source += str;
    for (let i = 0; i < str.length; i++) {
      run.push(index);
      offset.push(i);
    }
  });
  const { text, at } = fold(source);
  return {
    page,
    text,
    run: at.map((i) => run[i]),
    offset: at.map((i) => offset[i]),
    places: runs.map(({ transform: [, , , size, x, baseline] }) => ({
      x: x / sheet.width,
      y: (sheet.height - baseline - Math.abs(size)) / sheet.height,
    })),
  };
}

export function findInPage(index: PageIndex, query: string): Hit[] {
  const wanted = fold(query.trim()).text;
  if (wanted.length < 2) return [];
  const hits: Hit[] = [];
  for (
    let start = index.text.indexOf(wanted);
    start >= 0;
    start = index.text.indexOf(wanted, start + wanted.length)
  ) {
    const parts: Hit["parts"] = [];
    for (let i = start; i < start + wanted.length; i++) {
      // The space between two runs belongs to neither.
      if (index.text[i] === " " && index.run[i] !== index.run[i - 1]) continue;
      const last = parts.at(-1);
      if (last?.run === index.run[i]) last.to = index.offset[i] + 1;
      else
        parts.push({
          run: index.run[i],
          from: index.offset[i],
          to: index.offset[i] + 1,
        });
    }
    hits.push({ page: index.page, ...index.places[parts[0].run], parts });
  }
  return hits;
}
