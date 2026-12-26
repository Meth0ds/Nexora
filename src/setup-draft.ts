import {
  FormArray,
  FormControl,
  FormGroup,
  Validators,
  type AbstractControl,
  type ValidationErrors,
} from "@angular/forms";
import { errorText } from "./ipc-error";
import { isBookDate, parseMoney, today } from "./money";
import type { Action } from "./types";

export type SetupDataStep = "business" | "boxes" | "backups";
export interface SetupIssue {
  field: "business" | "date" | "amount" | "zero" | "boxes" | "directory";
  message: string;
  /** Position of the box that needs attention. */
  index?: number;
}

type BoxControl = FormGroup<{
  id: FormControl<string>;
  name: FormControl<string>;
}>;

const boxKey = (name: string) => name.trim().toLowerCase();

function boxName(control: AbstractControl<string>): ValidationErrors | null {
  const key = boxKey(control.value);
  if (!key) return { message: "Escribe un nombre para la caja." };
  const list = control.parent?.parent as FormArray<BoxControl> | undefined;
  const repeated = list?.controls.some(
    (box) =>
      box.controls.name !== control && boxKey(box.controls.name.value) === key,
  );
  return repeated ? { message: "Ya hay una caja con ese nombre." } : null;
}

function boxControl(id: string, name: string): BoxControl {
  return new FormGroup({
    id: new FormControl(id, { nonNullable: true }),
    name: new FormControl(name, { nonNullable: true, validators: [boxName] }),
  });
}

export class SetupDraft {
  readonly boxes = new FormArray<BoxControl>(
    [1, 2, 3, 10, 11].map((n) => boxControl(String(n), `Caja ${n}`)),
  );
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
      boxes: this.boxes,
      directory: new FormControl("", { nonNullable: true }),
    });
    // Renaming a box can solve or cause a repetition in another one.
    this.boxes.valueChanges.subscribe(() => this.checkNames());
  }

  private checkNames() {
    for (const box of this.boxes.controls)
      box.controls.name.updateValueAndValidity({ emitEvent: false });
  }

  addBox() {
    const used = new Set(
      this.boxes.controls.map((box) => boxKey(box.controls.name.value)),
    );
    let number = 1;
    while (used.has(`caja ${number}`)) number++;
    this.boxes.push(boxControl(crypto.randomUUID(), `Caja ${number}`));
  }

  removeBox(index: number) {
    if (this.boxes.length > 1) this.boxes.removeAt(index);
  }

  /** The opening amount in cents, or null while it cannot be read. */
  cents(): string | null {
    try {
      return parseMoney(this.form.controls.amount.value, true);
    } catch {
      return null;
    }
  }

  validate(step: SetupDataStep): SetupIssue | null {
    const v = this.form.getRawValue();
    if (step === "boxes") {
      const index = this.boxes.controls.findIndex((box) => box.invalid);
      return index < 0
        ? null
        : {
            field: "boxes",
            index,
            message:
              this.boxes.at(index).controls.name.getError("message") ??
              "Revisa el nombre de la caja.",
          };
    }
    if (step === "backups")
      return v.directory.trim()
        ? null
        : { field: "directory", message: "Indica dónde guardar tus copias." };
    if (!v.business.trim())
      return { field: "business", message: "Escribe el nombre de tu negocio." };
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
    return null;
  }

  prepare(): Extract<Action, { type: "initialize" }> {
    const v = this.form.getRawValue();
    const cents = parseMoney(v.amount, true);
    return {
      type: "initialize",
      settings: {
        business: v.business.trim(),
        opening_date: v.date,
        opening_cents: cents,
        backup_dir: v.directory,
        retention: 30,
        check_updates: true,
      },
      boxes: v.boxes.map(({ id, name }) => ({
        id,
        name: name.trim(),
        active: true,
      })),
      confirm_zero: cents === "0" && v.zero,
    };
  }
}
