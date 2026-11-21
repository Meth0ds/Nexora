import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { test as base, expect } from "@playwright/test";
import { monthRange, today } from "../../src/money";

const test = base.extend<{ isolatedBridge: string }>({
  isolatedBridge: async ({}, use, info) => {
    const child = spawn(resolve('src-tauri/target/debug/examples/dev_bridge' + (process.platform === 'win32' ? '.exe' : '')), [], {
      windowsHide: true,
      env: {...process.env, NEXORA_TEST_PORT:'0', NEXORA_TEST_DATA:info.outputPath('isolated-book')},
      stdio:['ignore','pipe','pipe']
    });
    try {
      const url = await new Promise<string>((resolve, reject) => {
        const timer=setTimeout(()=>reject(new Error('El libro aislado no abrió en 25 segundos')),25000);
        let output='';
        child.once('error', e=>{clearTimeout(timer);reject(e);});
        child.once('exit', code=>{clearTimeout(timer);reject(new Error('El puente terminó: '+code));});
        child.stdout.on('data', data=>{
          output+=String(data);
          const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);
          if(match){clearTimeout(timer);resolve(match[0]);}
        });
      });
      await use(url);
    } finally { child.kill(); }
  }
});

test("una escritura confirmada con lectura fallida nunca se repite al recuperar la vista", async ({
  page,
  request,
  isolatedBridge,
}, testInfo) => {
  const concept = "Guardado confirmado con recuperación de lectura " + randomUUID();
  const query = {
    ...monthRange(),
    text: "",
    boxes: [],
    kind: "",
    category: "",
    min_cents: "",
    max_cents: "",
    include_voided: false,
    show_empty: false,
  };
  const initial = await (
    await request.post(isolatedBridge + "/get_book", { data: { query } })
  ).json();
  if (!initial.settings) {
    const directory = await (
      await request.post(isolatedBridge + "/default_backup_dir", {
        data: {},
      })
    ).json();
    const setup = await request.post(isolatedBridge + "/mutate", {
      data: {
        action: {
          type: "initialize",
          settings: {
            business: "Recuperación de lectura",
            opening_date: query.from,
            opening_cents: "0",
            backup_dir: directory,
            retention: 30,
            check_updates: false,
          },
          boxes: [1, 2, 3, 10, 11].map((n) => ({
            id: String(n),
            name: "Caja " + n,
            active: true,
          })),
          confirm_zero: true,
        },
      },
    });
    expect(setup.ok(), await setup.text()).toBe(true);
  }
  await page.route('**/bridge/**', async route => {
    const command = new URL(route.request().url()).pathname.split('/').at(-1);
    const response = await route.fetch({url:isolatedBridge + '/' + command});
    await route.fulfill({response});
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Libro de caja", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Salida", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Nueva salida" });
  await form
    .getByRole("combobox", { name: "Concepto", exact: true })
    .fill(concept);
  await form.getByLabel("Importe", { exact: true }).fill("1,00");
  let writes = 0;
  await page.route("**/bridge/mutate_and_get_book", async (route) => {
    writes++;
    const result = await route.fetch({url:isolatedBridge + "/mutate_and_get_book"});
    const responseBody = await result.text();
    if (!result.ok()) {
      const evidence = { action:route.request().postDataJSON(), status:result.status(), response:responseBody, initialSettings:initial.settings };
      await testInfo.attach('write-failure', {body:JSON.stringify(evidence,null,2),contentType:'application/json'});
    }
    expect(result.ok(), responseBody).toBe(true);
    await route.fulfill({
      status: 400,
      json: {
        error:
          "NEXORA_WRITE_COMMITTED:Error de lectura simulado después de guardar",
      },
    });
  });
  await form.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText(
    "El cambio se ha guardado",
  );
  await expect(
    form.getByRole("button", { name: "Guardar", exact: true }),
  ).toBeDisabled();
  await form
    .getByRole("button", { name: "Actualizar libro", exact: true })
    .click();
  await expect(form).not.toBeVisible();
  await expect(
    page.locator(".movement-row").filter({
      has: page.getByRole("button", {
        name: concept,
        exact: true,
      }),
    }),
  ).toHaveCount(1);
  expect(writes).toBe(1);
});

test("registra diez salidas seguidas con teclado y conserva fecha, foco y saldo", async ({page, isolatedBridge}) => {
  await page.route("**/bridge/**", async route => {
    const command = new URL(route.request().url()).pathname.split("/").at(-1);
    const response = await route.fetch({url: isolatedBridge + "/" + command});
    await route.fulfill({response});
  });
  await page.goto("/");
  await page.getByLabel("Nombre del negocio").fill("Caja de prueba");
  await page.getByRole("button", {name: "Continuar"}).press("Enter");
  await page.getByRole("button", {name: "Continuar"}).press("Enter");
  await page.getByLabel("Efectivo inicial (€)").fill("100");
  await page.getByRole("button", {name: "Continuar"}).press("Enter");
  await page.getByRole("button", {name: "Abrir mi libro"}).press("Enter");
  await page.getByRole("button", {name: "Salida", exact: true}).press("Enter");
  const editor = page.getByRole("dialog", {name: "Nueva salida"});
  const amount = editor.getByLabel("Importe", {exact: true});
  for (let i = 1; i <= 10; i++) {
    await expect(editor.getByLabel("Fecha", {exact: true})).toHaveValue(today());
    await amount.fill("1,25");
    await editor.getByRole("combobox", {name: "Concepto", exact: true}).fill("Salida diaria " + i);
    await editor.getByRole("button", {name: i === 10 ? "Guardar" : "Guardar y añadir otra", exact: true}).press("Enter");
    if (i < 10) {
      await expect(amount).toHaveValue("");
      await expect(amount).toBeFocused();
    }
  }
  await expect(editor).toHaveCount(0);
  await expect(page.locator(".movement-row")).toHaveCount(10);
  await expect(page.getByTestId("closing-balance")).toHaveText("87,50 €");
});
