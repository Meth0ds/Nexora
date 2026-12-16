import { Directive, ElementRef, inject } from "@angular/core";
import { dateDisplay, editDate, type DateEdit } from "./date-edit";

@Directive({
  selector: "input[nxDateOverwrite]",
  host: {
    "[attr.inputmode]": "'numeric'",
    "(focus)": "focusStart()",
    "(keydown)": "onKey($event)",
    "(beforeinput)": "onBeforeInput($event)",
    "(paste)": "onPaste($event)",
  },
})
export class DateOverwriteDirective {
  private readonly field = inject<ElementRef<HTMLInputElement>>(ElementRef);

  focusStart() {
    // Keyboard navigation begins with the first digit. Pointer clicks can
    // subsequently position the caret at any digit as usual.
    this.field.nativeElement.setSelectionRange(0, 0);
  }

  onKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey ||
        event.metaKey || event.altKey || event.shiftKey) return;
    if (this.applyKey(event.key)) event.preventDefault();
  }

  onBeforeInput(event: InputEvent) {
    // Numeric virtual keyboards may not dispatch a keyboard event.
    if (event.defaultPrevented || event.isComposing || !event.cancelable) return;
    const key = event.inputType === "deleteContentBackward" ? "Backspace"
      : event.inputType === "deleteContentForward" ? "Delete"
      : event.inputType === "insertText" ? event.data : null;
    if (key !== null && this.applyKey(key)) event.preventDefault();
  }

  onPaste(event: ClipboardEvent) {
    const input = this.field.nativeElement;
    if (event.defaultPrevented || input.disabled || input.readOnly ||
        input.selectionStart !== 0 || input.selectionEnd !== input.value.length) return;
    const value = dateDisplay(event.clipboardData?.getData("text") ?? "");
    if (value === null) return;
    event.preventDefault();
    this.update({ value, caret: value.length }, "insertFromPaste");
  }

  private applyKey(key: string) {
    const input = this.field.nativeElement;
    const { selectionStart, selectionEnd } = input;
    if (input.disabled || input.readOnly || selectionStart === null ||
        selectionEnd === null) return false;
    const edit = editDate(input.value, selectionStart, selectionEnd, key);
    if (!edit) return false;
    const inputType = key === "Backspace" ? "deleteContentBackward"
      : key === "Delete" ? "deleteContentForward" : "insertText";
    this.update(edit, inputType);
    return true;
  }

  private update(edit: DateEdit, inputType: string) {
    const input = this.field.nativeElement;
    if (input.value !== edit.value) {
      input.value = edit.value;
      // Use the ordinary input event so Material and the existing Angular form
      // process the same text and preserve all normal date/range validation.
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
    }
    input.setSelectionRange(edit.caret, edit.caret);
  }
}
