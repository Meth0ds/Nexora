import { Directive, ElementRef, inject } from "@angular/core";

@Directive({
  selector: "input[nxMoneyInput]",
  host: { "(keydown)": "insertDecimal($event)" },
})
export class MoneyInputDirective {
  private readonly field = inject<ElementRef<HTMLInputElement>>(ElementRef);

  insertDecimal(event: KeyboardEvent) {
    const keypad = event.code === "NumpadDecimal" || event.location === 3;
    if (
      !keypad ||
      (event.key !== "." && event.key !== "Decimal") ||
      event.defaultPrevented ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;

    const input = this.field.nativeElement;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (input.disabled || input.readOnly || start === null || end === null)
      return;

    event.preventDefault();
    if (
      input.maxLength >= 0 &&
      input.value.length - (end - start) >= input.maxLength
    )
      return;
    input.setRangeText(",", start, end, "end");
    input.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: ",",
      }),
    );
  }
}
