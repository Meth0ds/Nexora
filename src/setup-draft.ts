import { FormControl, FormGroup, Validators } from "@angular/forms";
import { errorText } from "./ipc-error";
import { isBookDate, parseMoney, today } from "./money";
import type { Action } from "./types";

export interface SetupIssue {
  field: "business" | "boxes" | "date" | "amount" | "zero" | "directory";
  message: string;
}

export class SetupDraft {
  readonly boxes = [1, 2, 3, 10, 11].map((n) => ({
    id: String(n),
    name: `Caja ${n}`,
    active: true,
  }));
  readonly form;

  constructor(initialName: string) {
    this.form = new FormGroup({
      business: new FormControl(initialName, {
        nonNullable: true,
        validators: [Validators.required],
      }),
      date: new FormControl(today(), { nonNullable: true }),
      amount: new FormControl("0,00", { nonNullable: true }),
      zero: new FormControl(false, { nonNullable: true }),
      directory: new FormControl("", { nonNullable: true }),
    });
  }

  validate(step: number): SetupIssue | null {
    const v = this.form.getRawValue();
    if (step === 1 && !v.business.trim())
      return { field: "business", message: "Escribe el nombre de tu negocio." };
    if (step === 2 && !this.boxes.some((box) => box.active))
      return {
        field: "boxes",
        message: "Selecciona al menos una caja de venta.",
      };
    if (step === 3) {
      if (!isBookDate(v.date))
        return { field: "date", message: "Elige una fecha entre 1900 y 9999." };
      try {
        if (parseMoney(v.amount, true) === "0" && !v.zero)
          return {
            field: "zero",
            message: "Confirma que el efectivo inicial es cero.",
          };
      } catch (error) {
        return { field: "amount", message: errorText(error) };
      }
    }
    if (step === 4 && !v.directory.trim())
      return {
        field: "directory",
        message: "Indica dónde guardar tus copias.",
      };
    return null;
  }

  prepare(): Extract<Action, { type: "initialize" }> {
    const v = this.form.getRawValue();
    return {
      type: "initialize",
      settings: {
        business: v.business.trim(),
        opening_date: v.date,
        opening_cents: parseMoney(v.amount, true),
        backup_dir: v.directory,
        retention: 30,
        check_updates: true,
      },
      boxes: this.boxes.map((box) => ({ ...box })),
      confirm_zero: v.zero,
    };
  }
}
