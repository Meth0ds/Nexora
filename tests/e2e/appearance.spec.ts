import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { preview } from "../../src/preview";
import { monthRange, today } from "../../src/money";
import type { EntryView } from "../../src/types";

const origin = "http://127.0.0.1:1422";
const root = (page: Page) => page.locator("html");
const settings = (page: Page) =>
  page.getByRole("dialog", { name: "Ajustes", exact: true });
const picker = (page: Page) =>
  settings(page).getByRole("radiogroup", { name: "Tema", exact: true });
const chosen = (page: Page) =>
  picker(page).getByRole("radio", { checked: true });
const day = today();
const labels = { dark: "Oscuro", light: "Claro", system: "Sistema" } as const;

interface RevealSample {
  radii: number[];
  fullRadius: number;
}

async function observeThemeReveal(page: Page) {
  await page.addInitScript(() => {
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (update) => {
      const view = start(update);
      const sample = view.ready.then((): RevealSample => {
        const root = document.documentElement;
        const mask = () =>
          getComputedStyle(root, "::view-transition-new(root)").clipPath;
        mask();
        const animation = document
          .getAnimations()
          .find(
            (item): item is CSSAnimation =>
              item instanceof CSSAnimation &&
              item.animationName === "theme-reveal",
          );
        if (!animation?.effect)
          throw new Error("No se encontró la animación circular del tema.");
        const { activeDuration } = animation.effect.getComputedTiming();
        if (typeof activeDuration !== "number" || activeDuration <= 0)
          throw new Error(
            "La animación circular no tiene una duración válida.",
          );
        animation.pause();
        try {
          const radii = [0, 0.25, 0.5, 0.75, 0.99].map((progress) => {
            animation.currentTime = activeDuration * progress;
            return Number(mask().match(/^circle\(([\d.]+)px/)?.[1]);
          });
          return {
            radii,
            fullRadius: parseFloat(
              root.style.getPropertyValue("--theme-radius"),
            ),
          };
        } finally {
          animation.currentTime = 0;
          animation.play();
        }
      });
      void sample.catch(() => {});
      Object.assign(window, { themeRevealSample: sample });
      return view;
    };
  });
}

async function showAppearance(page: Page) {
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  await settings(page)
    .getByRole("button", { name: "Apariencia", exact: true })
    .click();
  await expect(picker(page)).toBeVisible();
}

async function chooseTheme(page: Page, theme: keyof typeof labels) {
  await picker(page)
    .getByRole("radio", { name: labels[theme], exact: true })
    .check();
}

async function installBook(
  page: Page,
  options: {
    locked?: boolean;
    uninitialized?: boolean;
    nativeTheme?: (value: string | null) => Promise<void>;
  } = {},
) {
  const mock = preview({
    ...monthRange(),
    text: "",
    boxes: [],
    kind: "",
    category: "",
    min_cents: "",
    max_cents: "",
    include_voided: false,
    show_empty: false,
  });
  const entry: EntryView = {
    id: "store-receipts",
    date: day,
    position: 1,
    kind: "collection",
    concept: "Recaudación de la mañana",
    cents: "128500",
    category: "Tienda",
    notes: "",
    boxes: ["1", "2"],
    allocations: [],
    allocated: false,
    voided: false,
    version: 1,
    created_at: "",
    updated_at: "",
    balance_cents: "153500",
    query_cents: "128500",
    pending: true,
  };
  if (options.uninitialized) mock.settings = null;
  else mock.settings!.business = "Papelería del barrio";
  mock.entries = [
    entry,
    {
      ...entry,
      id: "purchase",
      position: 2,
      kind: "expense",
      concept: "Compra de suministros",
      cents: "6200",
      boxes: [],
      category: "Material",
      pending: false,
      balance_cents: "147300",
      query_cents: "6200",
    },
  ];
  mock.days = [
    {
      date: day,
      count: 2,
      opening_cents: "25000",
      closing_cents: "147300",
      income_cents: "128500",
      outgoing_cents: "6200",
      adjustment_cents: "0",
    },
  ];
  mock.totals = {
    ...mock.totals,
    opening_cents: "25000",
    closing_cents: "147300",
    income_cents: "128500",
    outgoing_cents: "6200",
    pending_count: 1,
  };
  await page.exposeFunction(
    "recordNativeTheme",
    options.nativeTheme ?? (() => {}),
  );
  await page.addInitScript(
    ({ mock, locked }) => {
      const nativeTheme = (
        window as unknown as {
          recordNativeTheme: (value: string | null) => Promise<void>;
        }
      ).recordNativeTheme;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: "main" } },
          transformCallback: () => 1,
          invoke: async (
            command: string,
            args: Record<string, unknown> = {},
          ) => {
            switch (command) {
              case "plugin:event|listen":
                return 1;
              case "plugin:event|unlisten":
                return;
              case "license_status":
                return { required: false, state: "disabled", canWrite: true };
              case "security_status":
                return {
                  phase: locked ? "locked" : "plain",
                  protected: locked,
                  revision: 1,
                  session: locked ? null : "appearance-fixture",
                  metadataAvailable: true,
                };
              case "get_book":
                return { ...mock, query: args.query };
              case "monthly_budget":
                return {
                  revision: 0,
                  items: [],
                  spent: { Material: "6200" },
                  original_spent: { Material: "8200" },
                };
              case "recycle_list":
                return { days: 30, items: [] };
              case "update_configured":
                return false;
              case "plugin:app|version":
                return "1.7.6";
              case "plugin:window|set_theme":
                return nativeTheme(args.value as string | null);
              default:
                throw new Error("Comando inesperado: " + command);
            }
          },
        },
      });
    },
    { mock, locked: options.locked ?? false },
  );
}

for (const state of [
  { saved: undefined, system: "dark", effective: "dark" },
  { saved: "light", system: "dark", effective: "light" },
  { saved: "dark", system: "light", effective: "dark" },
  { saved: "invalid", system: "light", effective: "light" },
] as const) {
  test(`el primer arranque respeta ${state.saved ?? "Sistema"} con el sistema en ${state.system}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: state.system });
    if (state.saved)
      await page.addInitScript(
        (value) => localStorage.setItem("nexora.theme", value),
        state.saved,
      );
    await page.route(/\/main-[^/]+\.js$/, (route) => route.abort());
    await page.goto(origin);
    await expect(page.getByRole("status")).toHaveText("Abriendo tu libro…");
    await expect(root(page)).toHaveAttribute("data-theme", state.effective);
    await expect(root(page)).toHaveCSS("color-scheme", state.effective);
    await expect(root(page)).not.toHaveClass(/theme-(transition|reveal)/);
    if (state.effective === "dark") {
      await expect(page.locator("body")).toHaveCSS(
        "background-color",
        "rgb(10, 22, 29)",
      );
      await expect(page.locator(".boot-panel")).toHaveCSS(
        "background-color",
        "rgb(20, 41, 53)",
      );
    }
  });
}

test("el tema se revela progresivamente, conserva el foco y recuerda la elección", async ({
  page,
  browserName,
}) => {
  await page.emulateMedia({
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
  await observeThemeReveal(page);
  await page.goto(origin);
  await showAppearance(page);
  await expect(chosen(page)).toHaveAccessibleName("Sistema");
  for (const theme of ["dark", "light", "dark"] as const) {
    await chooseTheme(page, theme);
    const { radii, fullRadius } = await page.evaluate(
      () =>
        (window as unknown as { themeRevealSample: Promise<RevealSample> })
          .themeRevealSample,
    );
    expect(radii[0]).toBe(0);
    for (let index = 1; index < radii.length; index++) {
      expect(radii[index]).toBeGreaterThan(radii[index - 1]);
    }
    expect(radii.at(-1)!).toBeGreaterThan(fullRadius * 0.99);
    await expect(root(page)).toHaveAttribute("data-theme", theme);
    await expect(root(page)).not.toHaveClass(/theme-reveal/);
  }
  await expect(chosen(page)).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem("nexora.theme"))).toBe(
    "dark",
  );
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toBeVisible();
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  await showAppearance(page);
  await expect(chosen(page)).toHaveAccessibleName("Oscuro");
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await chooseTheme(page, "light");
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await expect(root(page)).not.toHaveClass(/theme-(transition|reveal)/);

  await chooseTheme(page, "system");
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await expect(settings(page)).toBeVisible();
  await expect(chosen(page)).toBeFocused();
  if (browserName === "chromium") {
    await page.emulateMedia({
      forcedColors: "active",
      reducedMotion: "no-preference",
    });
    await chooseTheme(page, "dark");
    await expect(root(page)).toHaveAttribute("data-theme", "dark");
    await expect(root(page)).not.toHaveClass(/theme-(transition|reveal)/);
    await expect(settings(page).locator("[aria-current=page]")).toHaveCSS(
      "outline-style",
      "solid",
    );
  }
});

test("activar movimiento reducido termina la transición de tema en curso", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (update) => {
      const view = start(update);
      // Keep the native transition alive even if the media change removes the CSS animation.
      const hold = view.ready.then(() => {
        const animation = document.documentElement.animate(
          [{ opacity: 1 }, { opacity: 1 }],
          {
            pseudoElement: "::view-transition-new(root)",
            duration: 10_000,
          },
        );
        animation.pause();
        return animation;
      });
      void hold.catch(() => {});
      Object.assign(window, { themeRevealHold: hold });
      return view;
    };
  });
  await page.emulateMedia({
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
  await page.goto(origin);
  await showAppearance(page);
  await chooseTheme(page, "dark");
  expect(
    await page.evaluate(async () => {
      const hold = (
        window as unknown as { themeRevealHold: Promise<Animation> }
      ).themeRevealHold;
      const animation = await hold;
      return (animation.effect as KeyframeEffect).pseudoElement;
    }),
  ).toBe("::view-transition-new(root)");
  await expect(root(page)).toHaveClass(/theme-reveal/);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(root(page)).not.toHaveClass(/theme-(transition|reveal)/, {
      timeout: 2000,
    });
    await expect(root(page)).toHaveAttribute("data-theme", "dark");
  } finally {
    await page.evaluate(async () => {
      const hold = (
        window as unknown as { themeRevealHold: Promise<Animation> }
      ).themeRevealHold;
      (await hold).cancel();
    });
  }
  await expect(chosen(page)).toBeFocused();
  await expect(chosen(page)).toHaveAccessibleName("Oscuro");
});

test("sin View Transition, la superficie de Ajustes interpola sus colores", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, "startViewTransition", {
      value: undefined,
    });
  });
  await page.emulateMedia({
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
  await page.goto(origin);
  await showAppearance(page);
  const surface = settings(page).locator(".mat-mdc-dialog-surface");
  const initial = await surface.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  const [colors] = await Promise.all([
    surface.evaluate((element) => {
      const colors = new Set<string>();
      return new Promise<string[]>((resolve) => {
        const end = performance.now() + 1000;
        function sample() {
          colors.add(getComputedStyle(element).backgroundColor);
          if (performance.now() < end) requestAnimationFrame(sample);
          else resolve([...colors]);
        }
        requestAnimationFrame(sample);
      });
    }),
    chooseTheme(page, "dark"),
  ]);
  expect(colors[0]).toBe(initial);
  expect(colors.length).toBeGreaterThan(3);
  expect(colors.at(-1)).not.toBe(initial);
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  await expect(root(page)).not.toHaveClass(/theme-(transition|reveal)/);
});

test("si se bloquea el almacenamiento, el tema se aplica para la sesión", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    Storage.prototype.getItem = function (key) {
      if (key === "nexora.theme")
        throw new DOMException("Bloqueado", "SecurityError");
      return get.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      if (key === "nexora.theme")
        throw new DOMException("Bloqueado", "SecurityError");
      set.call(this, key, value);
    };
  });
  await page.goto(origin);
  await showAppearance(page);
  await chooseTheme(page, "dark");
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  await expect(
    settings(page).getByText("El tema se conservará durante esta sesión."),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toBeVisible();
  await expect(root(page)).toHaveAttribute("data-theme", "light");
});

test("la barra nativa sigue la última elección aunque la llamada anterior tarde o falle", async ({
  page,
}) => {
  const calls: (string | null)[] = [];
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await installBook(page, {
    nativeTheme: async (value) => {
      calls.push(value);
      if (calls.length === 1) {
        await delayed;
        throw new Error("Tema nativo no disponible en esta llamada.");
      }
    },
  });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(origin);
  await showAppearance(page);
  try {
    await chooseTheme(page, "dark");
    await expect(root(page)).toHaveAttribute("data-theme", "dark");
    await expect.poll(() => calls).toEqual(["dark"]);
    await chooseTheme(page, "light");
    await chooseTheme(page, "system");
    await expect(root(page)).toHaveAttribute("data-theme", "light");
  } finally {
    release();
  }
  await expect.poll(() => calls).toEqual(["dark", null]);
  await expect(chosen(page)).toHaveAccessibleName("Sistema");
  await expect(chosen(page)).toBeFocused();
});

async function auditContrast(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(
    result.violations.map(({ id, nodes }) => ({
      id,
      elements: nodes.map(({ target, failureSummary }) => ({
        target,
        failureSummary,
      })),
    })),
  ).toEqual([]);
}

test("libro, calendario, formulario y ajustes oscuros mantienen contraste y caben en ventanas estrechas", async ({
  page,
}, info) => {
  await installBook(page);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(origin);
  await expect(page.locator(".movement-row")).toHaveCount(2);
  await auditContrast(page);
  await page.getByRole("radio", { name: "Vista por día" }).press("Space");
  await expect(page.locator("#book-day-title")).toBeVisible();
  await expect(page.locator(".closing")).toHaveCSS(
    "background-color",
    "rgb(24, 67, 62)",
  );
  await page.screenshot({
    path: info.outputPath("nexora-oscuro-1920.png"),
    animations: "disabled",
  });

  for (const [width, height] of [
    [1366, 768],
    [390, 620],
    [320, 480],
  ]) {
    await page.setViewportSize({ width, height });
    const opener = page.getByRole("button", {
      name: "Elegir fecha",
      exact: true,
    });
    await opener.press("Enter");
    const calendar = page.getByRole("dialog", { name: "Calendario" });
    await expect(calendar).toBeInViewport({ ratio: 0.98 });
    if (width === 1366) await auditContrast(page);
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  }

  await page
    .getByRole("button", { name: "Entrada", exact: true })
    .press("Enter");
  const entry = page.getByRole("dialog", { name: "Nueva entrada" });
  await entry.getByRole("checkbox", { name: "Caja 1", exact: true }).check();
  await auditContrast(page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Descartar", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 620 });
  await showAppearance(page);
  await expect(picker(page)).toBeInViewport({ ratio: 0.98 });
  await auditContrast(page);
  await settings(page).screenshot({
    path: info.outputPath("ajustes-oscuro-390.png"),
    animations: "disabled",
  });
});

test("el asistente y el libro bloqueado reciben el tema del sistema", async ({
  browser,
}) => {
  for (const locked of [false, true]) {
    const context = await browser.newContext({
      colorScheme: "dark",
      // Contrast is measured on the settled view, not while it fades in.
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    try {
      await installBook(page, { locked, uninitialized: !locked });
      await page.goto(origin);
      await expect(root(page)).toHaveAttribute("data-theme", "dark");
      await expect(
        page.getByRole("heading", {
          name: locked ? "Tu libro está bloqueado" : "Empecemos por tu negocio",
        }),
      ).toBeVisible();
      await auditContrast(page);
    } finally {
      await context.close();
    }
  }
});

test("Ajustes encuentra la densidad, preserva el foco y personaliza el libro", async ({
  page,
}, info) => {
  await installBook(page);
  await page.goto(origin);
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = settings(page);
  const search = panel.getByRole("searchbox", { name: "Buscar ajustes" });
  await expect(panel.locator("#settings-section-title")).toBeFocused();
  await page.keyboard.press("Control+f");
  await expect(search).toBeFocused();
  await search.fill("tema");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await search.fill("densidad");
  await panel.getByRole("searchbox").press("Enter");
  const density = panel.getByRole("combobox", { name: "Densidad del libro" });
  await expect(density).toBeFocused();
  await panel.screenshot({ path: info.outputPath("ajustes-escritorio.png") });
  await density.press("Enter");
  await page.getByRole("option", { name: "Compacta", exact: true }).click();
  await expect(page.locator(".app-shell")).toHaveClass(/compact/);
  await panel.getByRole("button", { name: "Deshacer", exact: true }).click();
  await expect(page.locator(".app-shell")).not.toHaveClass(/compact/);
  await density.focus();
  await page.setViewportSize({ width: 390, height: 730 });
  await expect(density).toBeVisible();
  await expect(density).toBeFocused();
  await panel.getByRole("button", { name: "Volver a Ajustes" }).click();
  await panel.getByRole("button", { name: "Espacio de trabajo" }).click();
  await panel
    .getByRole("switch", { name: "Mostrar Haber antes de Debe" })
    .click();
  await panel.getByRole("switch", { name: /Ocultar importes/ }).click();
  await panel.getByRole("button", { name: "Cerrar ventana" }).click();
  await page.setViewportSize({ width: 1440, height: 940 });
  await expect(
    page.locator(".ledger-table thead th.number").first(),
  ).toContainText("Haber");
  await expect(page.locator(".ledger-table td.number").first()).toContainText(
    "••••",
  );
  await page.reload();
  await expect(
    page.locator(".ledger-table thead th.number").first(),
  ).toContainText("Haber");
});

test("todas las secciones de Ajustes caben sin desplazamiento horizontal", async ({
  page,
}, info) => {
  await installBook(page);
  await page.goto(origin);
  const panel = settings(page);
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 540 : 900 });
    await page.emulateMedia({ colorScheme: width === 320 ? "dark" : "light" });
    await page.getByRole("button", { name: "Ajustes", exact: true }).click();
    const sections = panel.getByRole("navigation").getByRole("button");
    await expect(sections).toHaveCount(13);
    for (const [index, section] of (await sections.all()).entries()) {
      const title = (await section.innerText()).trim();
      await section.click();
      await expect(panel.locator("#settings-section-title")).toHaveText(title);
      const body = panel.locator(".settings-body");
      await expect(body).toBeVisible();
      await panel.screenshot({
        path: info.outputPath(`ajustes-${width}-${index}.png`),
      });
      const overflow = await body.evaluate(
        (el) => el.scrollWidth - el.clientWidth,
      );
      expect
        .soft(overflow, title + " a " + width + " px")
        .toBeLessThanOrEqual(1);
      if (width === 320)
        await panel.getByRole("button", { name: "Volver a Ajustes" }).click();
    }
    await panel.getByRole("button", { name: "Cerrar ventana" }).click();
    await expect(panel).toHaveCount(0);
  }
});

test("los perfiles de lectura indican la elección y el color se aplica a los controles Material", async ({
  page,
}, info) => {
  await installBook(page);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto(origin);
  await showAppearance(page);
  const panel = settings(page);
  const profiles = panel.getByRole("radiogroup", { name: "Perfil de lectura" });
  await profiles.getByRole("radio", { name: /Letra grande/ }).click();
  await expect(
    panel.getByRole("combobox", { name: "Texto del libro" }),
  ).toContainText("125 %");
  await panel.getByRole("combobox", { name: "Texto del libro" }).click();
  await page.getByRole("option", { name: "110 %", exact: true }).click();
  await expect(panel.getByText("Personalizado", { exact: true })).toBeVisible();
  await profiles.getByRole("radio", { name: /Compacto/ }).click();
  await expect(profiles.getByRole("radio", { name: /Compacto/ })).toBeChecked();
  const accent = panel.getByRole("radiogroup", { name: "Color de acento" });
  await accent.getByRole("radio", { name: "Violeta" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-accent", "violet");
  await expect(panel.locator('.swatch[data-tone="violet"]')).toHaveCSS(
    "background-color",
    "rgb(103, 64, 162)",
  );
  await panel.screenshot({
    path: info.outputPath("visualizacion.png"),
    animations: "disabled",
  });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await expect(panel.locator('.swatch[data-tone="violet"]')).toHaveCSS(
    "background-color",
    "rgb(215, 188, 255)",
  );
  await auditContrast(page);
  await page.setViewportSize({ width: 320, height: 540 });
  await expect(profiles).toHaveAttribute("aria-orientation", "vertical");
  expect(
    await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
});

test("Presupuestos distingue meses, límites y excesos sin perder el borrador", async ({
  page,
}, info) => {
  await installBook(page);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto(origin);
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = settings(page);
  await panel
    .getByRole("button", { name: "Presupuestos", exact: true })
    .click();
  const month = panel.getByLabel("Mes del presupuesto", { exact: true });
  const initial = await month.inputValue();
  expect(initial).toMatch(/^[a-záéíóú]+ de [0-9]{4}$/i);
  const next = panel.getByRole("button", { name: "Mes siguiente" });
  await next.click();
  await expect(month).not.toHaveValue(initial);
  await panel.getByRole("button", { name: "Mes anterior" }).click();
  await expect(month).toHaveValue(initial);
  const limit = panel.getByLabel("Límite (€) de Material", { exact: true });
  const bar = panel.getByRole("progressbar", { name: "Gasto de Material" });
  await limit.fill("80");
  await expect(month).toBeDisabled();
  await expect(next).toBeDisabled();
  await expect(
    panel.getByRole("button", { name: "Elegir mes y año" }),
  ).toBeDisabled();
  await expect(bar).toHaveAttribute("aria-valuenow", "77.5");
  await expect(panel.getByText("Disponible", { exact: true })).toBeVisible();
  await panel.screenshot({
    path: info.outputPath("presupuestos.png"),
    animations: "disabled",
  });
  await panel.getByRole("radio", { name: "Original" }).click();
  await expect(bar).toHaveAttribute("aria-valuenow", "100");
  await expect(panel.getByText("Exceso", { exact: true })).toBeVisible();
  await expect(panel.locator(".remaining").first()).toContainText("2,00");
  await panel.getByRole("button", { name: "Solo excesos" }).click();
  await limit.fill("120");
  await expect(limit).toBeVisible();
  await expect(panel.getByText("Disponible", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Ver todas", exact: true }).click();
  await limit.fill("0");
  await expect(panel.locator(".remaining").first()).toContainText("82,00");
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 540 });
  await auditContrast(page);
  expect(
    await panel
      .locator(".settings-body")
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await limit.fill("7,223");
  await expect(
    panel.getByRole("button", { name: "Guardar cambios", exact: true }),
  ).toBeDisabled();
  await panel.getByRole("button", { name: "Descartar", exact: true }).click();
  await expect(month).toBeEnabled();
  await expect(limit).toHaveValue("");
  await expect(bar).toHaveCount(0);
  await month.press("Enter");
  await expect(page.getByRole("grid")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("Categorías muestra el siguiente paso y distingue editar, fusionar y guardar", async ({
  page,
}, info) => {
  await installBook(page);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto(origin);
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = settings(page);
  await panel
    .getByRole("button", { name: "Categorías y reglas", exact: true })
    .click();
  const create = panel.getByRole("button", { name: "Nueva categoría" });
  const name = panel.getByLabel("Nombre de categoría", { exact: true });
  const search = panel.getByLabel("Buscar categorías", { exact: true });
  await expect(search).toHaveCount(0);
  await expect(
    panel.getByText("Reglas de registro", { exact: true }),
  ).toHaveCount(0);
  await page.mouse.move(0, 0);
  await panel.screenshot({
    path: info.outputPath("categorias.png"),
    animations: "disabled",
  });
  for (const category of ["Envíos", "Transporte"]) {
    await create.click();
    await expect(name).toBeFocused();
    await name.fill(category);
    await panel.getByRole("button", { name: "Aplicar al borrador" }).click();
    await expect(create).toBeFocused();
  }
  await expect(
    panel.getByText("Reglas de registro", { exact: true }),
  ).toBeVisible();
  await search.fill("envios");
  await expect(
    panel.getByRole("button", { name: "Editar Transporte" }),
  ).toHaveCount(0);
  await panel
    .getByRole("button", { name: "Limpiar búsqueda de categorías" })
    .click();
  await expect(search).toBeFocused();
  await panel.getByRole("button", { name: "Editar Envíos" }).click();
  const merge = panel.getByRole("button", { name: "Fusionar categorías" });
  await expect(merge).toHaveAttribute("aria-expanded", "false");
  await merge.click();
  await panel.getByRole("combobox", { name: "Fusionar con" }).click();
  await page.getByRole("option", { name: "Transporte" }).click();
  await expect(name).toBeDisabled();
  await merge.click();
  await expect(name).toBeEnabled();
  await panel.getByRole("button", { name: "Cancelar edición" }).click();
  await panel.getByLabel("Si el concepto contiene").fill("mensajería");
  await panel.getByRole("combobox", { name: "Sugerir categoría" }).click();
  await page.getByRole("option", { name: "Envíos" }).click();
  await panel.getByRole("button", { name: "Añadir regla" }).click();
  const tester = panel.getByRole("button", { name: "Probar las reglas" });
  await tester.click();
  const example = panel.getByLabel("Concepto de ejemplo");
  await example.fill("Servicio de MENSAJERÍA");
  await expect(panel.getByText("Categoría sugerida · Envíos")).toBeVisible();
  await example.fill("Alquiler");
  await expect(panel.getByText("Ninguna regla coincide")).toBeVisible();
  await tester.click();
  await expect(
    panel.getByRole("button", { name: "Guardar categorías y reglas" }),
  ).toBeEnabled();
  await panel.locator(".settings-body").evaluate((el) => (el.scrollTop = 0));
  await expect(
    panel.getByRole("button", { name: "Guardar categorías y reglas" }),
  ).toBeInViewport();
  await panel.screenshot({
    path: info.outputPath("reglas.png"),
    animations: "disabled",
  });
  await panel.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(search).toHaveCount(0);
});

test("Ajustes localiza controles concretos y conserva los borradores entre secciones", async ({
  page,
}) => {
  await installBook(page);
  await page.goto(origin);
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = settings(page);
  const search = panel.getByRole("searchbox", { name: "Buscar ajustes" });
  await expect(panel.locator("#settings-section-title")).toBeFocused();
  const locate = async (term: string) => {
    await page.keyboard.press("Control+f");
    await expect(search).toBeFocused();
    await search.fill(term);
    await search.press("Enter");
  };
  await locate("saldo mínimo");
  const minimum = panel.getByRole("switch", { name: "Saldo mínimo" });
  await expect(minimum).toBeFocused();
  await minimum.click();
  const save = panel.getByRole("button", { name: "Guardar avisos" });
  await expect(save).toBeDisabled();
  const amount = panel.getByLabel("Saldo mínimo (€)");
  await amount.fill("200");
  await expect(save).toBeEnabled();
  await locate("carpeta de copias");
  const folder = panel.locator("#backup-folder");
  await expect(folder).toBeFocused();
  await folder.fill("Copias de diciembre");
  await locate("restaurar");
  await expect(panel.locator("#restore-section-title")).toBeFocused();
  await locate("confirmar");
  await expect(panel.locator("#category-limit")).toBeFocused();
  const pending = panel.getByRole("button", {
    name: "Revisar cambios pendientes",
  });
  await pending.click();
  await page.getByRole("menuitem", { name: "Copias de seguridad" }).click();
  await expect(folder).toBeVisible();
  await expect(folder).toHaveValue("Copias de diciembre");
  await pending.click();
  await page.getByRole("menuitem", { name: "Avisos" }).click();
  await expect(amount).toHaveValue(/^200(,00)?$/);
  await panel.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(minimum).not.toBeChecked();
  await pending.click();
  await expect(page.getByRole("menuitem")).toHaveCount(1);
  await expect(
    page.getByRole("menuitem", { name: "Copias de seguridad" }),
  ).toBeVisible();
});

test("Ajustes ofrece destinos concretos y navegación con flechas desde el buscador", async ({
  page,
}) => {
  await installBook(page);
  await page.goto(origin);
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = settings(page);
  const search = panel.getByRole("searchbox", { name: "Buscar ajustes" });
  const index = panel.getByRole("navigation");
  await search.fill("seguridad");
  await expect(index.getByRole("button").first()).toContainText("Seguridad");
  await search.press("ArrowDown");
  await expect(index.getByRole("button").first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(index.getByRole("button").last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await search.fill("haber");
  await expect(index.getByText("Orden de Debe y Haber")).toBeVisible();
  await search.press("Enter");
  const order = panel.getByRole("switch", {
    name: "Mostrar Haber antes de Debe",
  });
  await expect(order).toBeFocused();
  const sample = panel.locator("nx-settings-ledger-preview");
  await expect(sample.locator(".labels .num").first()).toHaveText("Debe");
  await order.click();
  await expect(sample.locator(".labels .num").first()).toHaveText("Haber");
  await panel.getByRole("switch", { name: "Mostrar columna de saldo" }).click();
  await expect(sample.locator(".labels .num")).toHaveCount(2);
  await panel.getByRole("switch", { name: /Ocultar importes/ }).click();
  await expect(sample).not.toContainText("€");
  await expect(sample).toContainText("••••");
  await panel.getByRole("button", { name: "Apariencia", exact: true }).click();
  await expect(sample).not.toContainText("€");
  await expect(sample).toContainText("Importes ocultos");
});

test("el menú de categorías y la prioridad de las reglas actualizan el borrador y la simulación", async ({
  page,
}) => {
  await installBook(page);
  await page.goto(origin);
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = settings(page);
  const button = (name: string) =>
    panel.getByRole("button", { name, exact: true });
  await button("Categorías y reglas").click();
  for (const name of ["Gastos", "Gasolina", "Luz"]) {
    await button("Nueva categoría").click();
    await panel.getByLabel("Nombre de categoría").fill(name);
    await button("Océano").click();
    await expect(button("Océano")).toHaveAttribute("aria-pressed", "true");
    await button("Aplicar al borrador").click();
  }
  await button("Ordenar Luz").click();
  await page.getByRole("menuitem", { name: "Mover al principio" }).click();
  await expect(panel.locator(".items li strong")).toHaveText([
    "Luz",
    "Gastos",
    "Gasolina",
  ]);
  for (const [term, category] of [
    ["Gas", "Gastos"],
    ["Gasolina", "Gasolina"],
  ]) {
    await panel.getByLabel("Si el concepto contiene").fill(term);
    await panel.getByRole("combobox", { name: "Sugerir categoría" }).click();
    await page.getByRole("option", { name: category, exact: true }).click();
    await button("Añadir regla").click();
  }
  await button("Probar las reglas").click();
  await panel.getByLabel("Concepto de ejemplo").fill("Gasolina de diciembre");
  await expect(panel.getByText("Categoría sugerida · Gastos")).toBeVisible();
  await button("Prioridad de Gasolina").click();
  await page.getByRole("menuitem", { name: "Subir una posición" }).click();
  await expect(panel.getByText("Categoría sugerida · Gasolina")).toBeVisible();
  await button("Descartar cambios").click();
  await expect(panel.getByText("Aún no tienes categorías")).toBeVisible();
});

test("los atajos impiden duplicados y la guía muestra la combinación restaurada", async ({
  page,
}) => {
  await installBook(page);
  await page.goto(origin);
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  const panel = settings(page);
  await panel
    .getByRole("button", { name: "Atajos de teclado", exact: true })
    .click();
  const income = panel.getByRole("combobox", { name: "Nueva entrada" });
  const guide = panel
    .locator("dt")
    .filter({ hasText: "Nueva entrada" })
    .locator("xpath=following-sibling::dd");
  await income.click();
  await expect(page.getByRole("option", { name: /\+ S$/ })).toBeDisabled();
  await page.getByRole("option", { name: /\+ I$/ }).click();
  await expect(guide.locator("kbd").last()).toHaveText("I");
  await panel.getByRole("button", { name: "Restablecer atajos" }).click();
  await expect(guide.locator("kbd").last()).toHaveText("E");
  await panel.getByRole("button", { name: "Deshacer" }).click();
  await expect(guide.locator("kbd").last()).toHaveText("I");
});
