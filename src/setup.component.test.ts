import "@angular/compiler";
import { Injector, runInInjectionContext } from "@angular/core";
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  call: vi.fn().mockResolvedValue("/backups"),
}));
vi.mock("./api", () => ({
  api: { mutate: mocks.mutate },
  call: mocks.call,
  chooseDirectory: vi.fn(),
}));
import { SetupComponent } from "./setup.component";
import { BookService } from "./book.service";
it("reintenta solo la lectura tras una inicialización confirmada", async () => {
  const load = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  mocks.mutate.mockResolvedValue("settings");
  const injector = Injector.create({
    providers: [{ provide: BookService, useValue: { load } }],
  });
  const setup = runInInjectionContext(injector, () => new SetupComponent());
  setup.step.set(4);
  setup.form.patchValue({
    business: "Prueba",
    amount: "1,00",
    directory: "/backups",
  });
  await setup.next();
  expect(setup.initialized()).toBe(true);
  expect(setup.error()).toContain("ya está configurado");
  await setup.next();
  expect(mocks.mutate).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledTimes(2);
  expect(setup.error()).toBe("");
  injector.destroy();
});
