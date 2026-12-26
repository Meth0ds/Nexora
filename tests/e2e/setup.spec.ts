import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { desktopSetup, recoveryKey } from "./setup-fixture";

const origin = "http://127.0.0.1:1422";
const next = (page: Page) =>
  page.getByRole("button", { name: "Continuar", exact: true });
const box = (page: Page, position: number) =>
  page.getByRole("textbox", { name: `Nombre de la caja (${position} de` });

async function start(page: Page) {
  await page.goto(origin);
  await page.getByLabel("Nombre del negocio o del libro").fill("La Plaza");
  await page.getByLabel("Efectivo inicial (€)").fill("1.450,50");
}

test("crea el libro con las cajas renombradas, añadidas y quitadas", async ({
  page,
}) => {
  const writes = await desktopSetup(page);
  await start(page);
  await next(page).click();
  await expect(page.getByRole("textbox")).toHaveCount(5);
  await box(page, 1).fill("Barra");
  await page.getByRole("button", { name: "Quitar Caja 2" }).click();
  await expect(box(page, 2)).toBeFocused();
  await expect(box(page, 2)).toHaveValue("Caja 3");
  await page.getByRole("button", { name: "Añadir caja" }).click();
  await expect(box(page, 5)).toBeFocused();
  // The proposed name is selected, so typing replaces it.
  await page.keyboard.type("barra");
  await expect(page.getByText("Ya hay una caja con ese nombre.")).toHaveCount(
    2,
  );
  await next(page).click();
  await expect(box(page, 1)).toBeFocused();
  await box(page, 5).fill("Terraza");
  await expect(page.getByText("Ya hay una caja con ese nombre.")).toHaveCount(
    0,
  );
  await next(page).click();
  await page.getByRole("button", { name: "Elegir carpeta" }).click();
  await expect(page.getByLabel("Carpeta de copias")).toHaveValue(
    "/Volumes/Disco externo/Nexora",
  );
  await next(page).click();
  await page.getByRole("radio", { name: /Continuar sin cifrar/ }).check();
  await next(page).click();
  await expect(
    page.getByRole("heading", { name: "Revisa tu libro" }),
  ).toBeFocused();
  await expect(page.getByRole("region", { name: "Cajas" })).toContainText(
    "Barra · Caja 3 · Caja 10 · Caja 11 · Terraza",
  );
  await page.getByRole("button", { name: "Crear libro", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Libro de caja" }),
  ).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].args.action).toMatchObject({
    type: "initialize",
    settings: {
      business: "La Plaza",
      opening_cents: "145050",
      backup_dir: "/Volumes/Disco externo/Nexora",
    },
    boxes: [
      { id: "1", name: "Barra", active: true },
      { id: "3", name: "Caja 3" },
      { id: "10", name: "Caja 10" },
      { id: "11", name: "Caja 11" },
      { name: "Terraza" },
    ],
    confirm_zero: false,
  });
});

test("la última caja no se puede quitar", async ({ page }) => {
  await desktopSetup(page);
  await start(page);
  await next(page).click();
  for (const name of ["Caja 1", "Caja 2", "Caja 3", "Caja 10"])
    await page
      .getByRole("button", { name: `Quitar ${name}`, exact: true })
      .click();
  const last = page.getByRole("button", { name: "Quitar Caja 11" });
  await expect(last).toBeDisabled();
  await last.click({ force: true });
  await expect(page.getByRole("textbox")).toHaveCount(1);
});

test("empezar con cero pide confirmarlo y el resumen refleja lo escrito", async ({
  page,
}) => {
  await desktopSetup(page);
  await page.goto(origin);
  const summary = page.getByRole("complementary", {
    name: "Resumen del libro",
  });
  const zero = page.getByRole("checkbox", { name: /efectivo inicial es cero/ });
  await expect(page.getByLabel("Nombre del negocio o del libro")).toBeFocused();
  await expect(summary).toContainText("Sin nombre todavía");
  await page.getByLabel("Nombre del negocio o del libro").fill("La Plaza");
  await expect(summary).toContainText("La Plaza");
  await next(page).click();
  await expect(zero).toBeFocused();
  await expect(
    page.getByText("Confirma que el efectivo inicial es cero."),
  ).toBeVisible();
  await page.getByLabel("Efectivo inicial (€)").fill("20");
  await expect(zero).toHaveCount(0);
  await expect(summary).toContainText("20,00 €");
  await page.getByLabel("Efectivo inicial (€)").fill("0");
  await zero.check();
  await next(page).click();
  await expect(
    page.getByRole("heading", { name: "Tus cajas de venta" }),
  ).toBeFocused();
});

test("los pasos hechos permiten volver y los siguientes esperan", async ({
  page,
}) => {
  await desktopSetup(page);
  await start(page);
  const tab = (name: string) => page.getByRole("tab", { name });
  await expect(tab("Copias")).toBeDisabled();
  await tab("Copias").click({ force: true });
  await expect(
    page.getByRole("heading", { name: "Empecemos por tu negocio" }),
  ).toBeVisible();
  await next(page).click();
  await next(page).click();
  await next(page).click();
  await page.getByRole("radio", { name: /Cifrar con contraseña/ }).check();
  await next(page).click();
  const phrase = "una frase larga de prueba";
  await page.getByLabel("Contraseña del libro", { exact: true }).fill(phrase);
  await page.getByLabel("Repite la contraseña", { exact: true }).fill(phrase);
  await next(page).click();
  await page
    .getByLabel("Introduce la clave que has guardado", { exact: true })
    .fill(recoveryKey.replaceAll("-", " ").toUpperCase());
  await next(page).click();
  await page.getByRole("button", { name: "Editar negocio" }).click();
  const name = page.getByLabel("Nombre del negocio o del libro");
  await expect(name).toHaveValue("La Plaza");
  await name.fill("El Puerto");
  // Protection stays complete, so the review can be opened again directly.
  await tab("Protección").click();
  await expect(
    page.getByRole("heading", { name: "Guarda tu clave de emergencia" }),
  ).toBeFocused();
  await next(page).click();
  await expect(page.getByRole("region", { name: "Negocio" })).toContainText(
    "El Puerto",
  );
});

test("un fallo al crear conserva los datos y permite reintentar", async ({
  page,
}) => {
  const writes = await desktopSetup(
    page,
    "No se puede escribir en la carpeta.",
  );
  await start(page);
  await next(page).click();
  await next(page).click();
  await next(page).click();
  await page.getByRole("radio", { name: /Continuar sin cifrar/ }).check();
  await next(page).click();
  const create = page.getByRole("button", { name: "Crear libro", exact: true });
  await create.click();
  await expect(page.getByRole("alert")).toContainText(
    "No se puede escribir en la carpeta.",
  );
  await expect(create).toBeEnabled();
  await page.getByRole("button", { name: "Editar copias" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByLabel("Carpeta de copias")).not.toHaveValue("");
  expect(writes).toHaveLength(1);
});

for (const [width, height, colorScheme] of [
  [1440, 900, "light"],
  [768, 900, "dark"],
  [320, 480, "light"],
] as const) {
  test(`cada paso es accesible y cabe a ${width} px`, async ({ page }) => {
    await desktopSetup(page);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await start(page);
    const check = async () => {
      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(
        violations.map(({ id, nodes }) => [id, nodes.map((n) => n.html)]),
      ).toEqual([]);
      expect(
        await page.evaluate(() => {
          const body = document.querySelector(".setup-body")!;
          return [
            document.documentElement.scrollWidth - innerWidth,
            document.documentElement.scrollHeight - innerHeight,
            body.scrollWidth - body.clientWidth,
          ];
        }),
      ).toEqual([0, 0, 0]);
      await expect(page.locator('button[type="submit"]')).toBeInViewport({
        ratio: 0.98,
      });
    };
    await check();
    for (const heading of [
      "Tus cajas de venta",
      "Copias de seguridad",
      "Protege tu libro",
    ]) {
      await next(page).press("Enter");
      const title = page.getByRole("heading", { name: heading });
      await expect(title).toBeFocused();
      await expect(title).toBeInViewport();
      await check();
    }
    await page.getByRole("radio", { name: /Continuar sin cifrar/ }).check();
    await expect(next(page)).toBeEnabled();
    await next(page).press("Enter");
    await expect(
      page.getByRole("heading", { name: "Revisa tu libro" }),
    ).toBeFocused();
    await check();
  });
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`las transiciones siguen la dirección del recorrido (${reducedMotion})`, async ({
    page,
  }) => {
    await desktopSetup(page);
    await page.emulateMedia({ reducedMotion });
    await start(page);
    const running = () =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter(
              (animation) =>
                Number(animation.effect?.getComputedTiming().duration) > 1,
            ).length,
      );
    await expect.poll(running).toBe(0);
    // Counts what each action starts, however short it is.
    const starts = async (action: () => Promise<unknown>) => {
      await page.evaluate(() => {
        const seen = new Set<Animation>();
        Object.assign(window, { seen });
        const watch = () => {
          for (const animation of document.getAnimations())
            if (Number(animation.effect?.getComputedTiming().duration) > 1)
              seen.add(animation);
          requestAnimationFrame(watch);
        };
        watch();
      });
      await action();
      await expect.poll(running).toBe(0);
      return page.evaluate(
        () => (window as unknown as { seen: Set<Animation> }).seen.size,
      );
    };
    const moves = reducedMotion === "no-preference";
    const view = page.locator(".setup-step .view");
    expect((await starts(() => next(page).click())) > 0).toBe(moves);
    await expect(view).not.toHaveClass(/backward/);
    await page.getByRole("button", { name: "Quitar Caja 2" }).click();
    // The fading picture of the removed box does not stay in the page.
    await expect(page.locator("nx-setup-boxes li")).toHaveCount(4);
    await page.getByRole("button", { name: "Atrás" }).click();
    await expect(view).toHaveClass(/backward/);
    await expect(
      page.getByRole("heading", { name: "Empecemos por tu negocio" }),
    ).toBeFocused();
  });
}
