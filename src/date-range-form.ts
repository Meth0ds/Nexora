import { FormControl, FormGroup } from "@angular/forms";
import { calendarDate, calendarIso } from "./calendar";

export function dateRangeForm(from = "", to = "") {
  return new FormGroup({
    from: new FormControl(calendarDate(from)),
    to: new FormControl(calendarDate(to)),
  });
}

export function dateRangeValue(form: ReturnType<typeof dateRangeForm>) {
  const { from, to } = form.getRawValue();
  return {
    from: from ? calendarIso(from) : "",
    to: to ? calendarIso(to) : "",
  };
}
