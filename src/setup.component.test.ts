// @vitest-environment jsdom
import "@angular/compiler";
import { ElementRef, Injector, runInInjectionContext } from "@angular/core";
import { BreakpointObserver } from "@angular/cdk/layout";
import { NEVER } from "rxjs";
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  call: vi.fn().mockResolvedValue("/backups"),
  chooseDirectory: vi.fn(),
}));
vi.mock("./api", () => ({
  api: { mutate: mocks.mutate },
  call: mocks.call,
  chooseDirectory: mocks.chooseDirectory,
  currentBookSession: () => "sesión de prueba",
  desktop: false,
}));
import { SetupComponent } from "./setup.component";
import { BookService } from "./book.service";
import { BookSecurity } from "./book-security.service";

afterEach(() => vi.clearAllMocks());

function setupFixture() {
  const load = vi.fn().mockResolvedValue(true);
  const refresh = vi.fn().mockResolvedValue("applied");
  const run = vi.fn().mockResolvedValue(undefined);
  const sync = vi.fn().mockResolvedValue(undefined);
  const injector = Injector.create({
    providers: [
      { provide: BookService, useValue: { load, refresh } },
      {
        provide: BookSecurity,
        useValue: { state: () => ({ phase: "unlocked" }), run, sync },
      },
      { provide: BreakpointObserver, useValue: { observe: () => NEVER } },
      {
        provide: ElementRef,
        useValue: new ElementRef(document.createElement("nx-setup")),
      },
    ],
  });
  const setup = runInInjectionContext(injector, () => new SetupComponent());
  setup.step.set("review");
  // Focus needs a rendered view. The end-to-end tests cover it.
  vi.spyOn(
    setup as unknown as { focusAfterRender: () => void },
    "focusAfterRender",
  ).mockImplementation(() => undefined);
  setup.form.patchValue({
    business: "Prueba",
    amount: "1,00",
    directory: "/backups",
  });
  return { setup, injector, load, refresh, run, sync };
}

it("reintenta solo la lectura tras una inicialización confirmada", async () => {
  const { setup, injector, load } = setupFixture();
  load.mockResolvedValueOnce(false);
  mocks.mutate.mockResolvedValue("settings");
  await setup.next();
  expect(setup.initialized()).toBe(true);
  expect(setup.error()).toContain("ya está configurado");
  await setup.next();
  expect(mocks.mutate).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledTimes(2);
  expect(setup.error()).toBe("");
  injector.destroy();
});

it("no repite una creación cifrada confirmada aunque falle la respuesta y la primera lectura", async () => {
  const { setup, injector, refresh, run } = setupFixture();
  const protection = setup.protection;
  protection.choice.set("encrypted");
  protection.stage.set("recovery");
  protection.password.set("una contraseña de prueba");
  protection.recovery.set("clave generada");
  protection.confirmation.set("clave generada");
  run.mockRejectedValueOnce({
    code: "WRITE_COMMITTED",
    message: "Fallo tras crear",
  });
  refresh.mockResolvedValueOnce("failed");
  await setup.next();
  expect(setup.initialized()).toBe(true);
  expect(setup.error()).toBe("Fallo tras crear");
  expect(protection.password()).toBe("");
  expect(protection.recovery()).toBe("");
  expect(protection.confirmation()).toBe("");
  expect(run).toHaveBeenCalledWith("security_initialize_book", {
    session: "sesión de prueba",
    request: {
      settings: expect.objectContaining({
        business: "Prueba",
        opening_cents: "100",
      }),
      boxes: setup.draft.prepare().boxes,
      confirmZero: false,
      password: "una contraseña de prueba",
      recovery: "clave generada",
      confirmation: "clave generada",
    },
  });
  await setup.next();
  expect(setup.error()).toContain("ya está configurado");
  await setup.next();
  expect(setup.error()).toBe("");
  expect(run).toHaveBeenCalledOnce();
  expect(mocks.mutate).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledTimes(2);
  injector.destroy();
});

it("descarta la clave de emergencia si se cierra el asistente durante su generación", async () => {
  const { setup, injector } = setupFixture();
  let resolve!: (code: string) => void;
  mocks.call.mockReturnValueOnce(
    new Promise<string>((done) => (resolve = done)),
  );
  setup.protection.password.set("una contraseña de prueba");
  const pending = setup.generateRecovery();
  injector.destroy();
  resolve("clave tardía");
  await pending;
  expect(setup.protection.recovery()).toBe("");
  expect(setup.protection.password()).toBe("");
});

it("la carpeta elegida prevalece sobre una respuesta tardía de la carpeta predeterminada", async () => {
  let resolve!: (path: string) => void;
  mocks.call.mockReturnValueOnce(
    new Promise<string>((done) => (resolve = done)),
  );
  mocks.chooseDirectory.mockResolvedValueOnce("/personal");
  const { setup, injector } = setupFixture();
  await setup.choose();
  resolve("/por-defecto");
  await Promise.resolve();
  expect(setup.form.controls.directory.value).toBe("/personal");
  injector.destroy();
});

it("evita una segunda sincronización tras abrir la sesión cifrada y bloquea dobles envíos", async () => {
  const { setup, injector, refresh, run, sync } = setupFixture();
  setup.protection.choice.set("encrypted");
  setup.protection.stage.set("recovery");
  setup.protection.password.set("una contraseña de prueba");
  setup.protection.recovery.set("clave generada");
  setup.protection.confirmation.set("clave generada");
  await Promise.all([setup.next(), setup.next()]);
  expect(run).toHaveBeenCalledOnce();
  expect(sync).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledOnce();
  expect(setup.initialized()).toBe(true);
  expect(setup.error()).toBe("");
  injector.destroy();
});

it("no crea el libro si un paso editado después ha dejado de ser válido", async () => {
  const { setup, injector } = setupFixture();
  setup.form.patchValue({ business: " " });
  await setup.next();
  expect(setup.step()).toBe("business");
  expect(mocks.mutate).not.toHaveBeenCalled();
  injector.destroy();
});

it("solo da un paso por completado mientras sus datos siguen siendo válidos", async () => {
  const { setup, injector } = setupFixture();
  setup.step.set("business");
  await setup.next();
  expect(setup.step()).toBe("boxes");
  expect([...setup.completed()]).toEqual(["business"]);
  setup.form.patchValue({ business: "" });
  expect([...setup.completed()]).toEqual([]);
  injector.destroy();
});
