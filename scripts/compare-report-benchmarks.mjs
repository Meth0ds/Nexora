import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const [referencePath, candidatePath] = process.argv.slice(2);
if (!referencePath || !candidatePath) {
  throw new Error(
    "Uso: node scripts/compare-report-benchmarks.mjs REFERENCIA RESULTADOS",
  );
}

async function readCases(folder) {
  const cases = new Map();
  const files = await readdir(folder, { recursive: true });
  for (const file of files.filter((name) =>
    /(?:^|[\\/])metrics\.json$/.test(name),
  )) {
    const row = JSON.parse(await readFile(join(folder, file), "utf8"));
    const { platform, arch, format, movements, paper, notes, partSize } = row;
    if (!format) continue;
    const key = [
      platform,
      arch,
      format,
      movements,
      paper,
      notes,
      partSize,
    ].join("/");
    const samples = cases.get(key) ?? [];
    samples.push(row);
    cases.set(key, samples);
  }
  if (cases.size === 0)
    throw new Error(`Sin perfiles de informes en ${folder}`);
  return cases;
}

function summarize(rows, field) {
  const values = rows.map((row) => row[field]).sort((a, b) => a - b);
  if (
    values.length < 3 ||
    values.some((value) => !Number.isFinite(value) || value <= 0)
  ) {
    throw new Error(`${field} requiere al menos tres muestras válidas`);
  }
  const mid = Math.floor(values.length / 2);
  return {
    median:
      values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2,
    min: values[0],
    max: values.at(-1),
  };
}

const [reference, candidate] = await Promise.all([
  readCases(referencePath),
  readCases(candidatePath),
]);
for (const [key, rows] of reference) {
  const current = candidate.get(key);
  if (!current) throw new Error(`Falta el caso ${key} en los resultados`);
  for (const field of ["generation_ms", "sampled_peak_heap_bytes"]) {
    const baseline = summarize(rows, field);
    const observed = summarize(current, field);
    const limit = baseline.median * 1.25;
    const exceedsBudget = observed.median > limit;
    if (exceedsBudget) process.exitCode = 1;
    console.log(
      JSON.stringify({
        case: key,
        field,
        baseline,
        observed,
        limit,
        exceedsBudget,
      }),
    );
  }
}
