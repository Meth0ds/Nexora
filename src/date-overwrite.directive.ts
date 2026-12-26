import { Directive, ElementRef, inject } from "@angular/core";
import { dateDisplay, editDate, type DateEdit } from "./date-edit";

@Directive({
  selector: "input[nxDateOverwrite]",
  host: {
    "[attr.inputmode]": "'numeric'",
    "(focus)": "focusStart()",
    "(click)": "selectionChanged()",
    "(input)": "selectionChanged()",
    "(keydown)": "onKey($event)",
    "(beforeinput)": "onBeforeInput($event)",
    "(paste)": "onPaste($event)",
  },
})
export class DateOverwriteDirective {
  private readonly field = inject<ElementRef<HTMLInputElement>>(ElementRef);

  private freshFocus = false;

  focusStart() {
    // Never change a native selection on focus: browsers, autofill, assistive
    // tools and programmatic select()/fill() may already have selected text.
    this.freshFocus = true;
  }

  selectionChanged() {
    this.freshFocus = false;
  }

  onKey(event: KeyboardEvent) {
    const first = this.freshFocus;
    this.freshFocus = false;
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    )
      return;
    if (this.applyKey(event.key, first)) event.preventDefault();
  }

  onBeforeInput(event: InputEvent) {
    // Numeric virtual keyboards may not dispatch a keyboard event.
    const first = this.freshFocus;
    this.freshFocus = false;
    if (event.defaultPrevented || event.isComposing || !event.cancelable)
      return;
    const key =
      event.inputType === "deleteContentBackward"
        ? "Backspace"
        : event.inputType === "deleteContentForward"
          ? "Delete"
          : event.inputType === "insertText"
            ? event.data
            : null;
    if (key !== null && this.applyKey(key, first)) event.preventDefault();
  }

  onPaste(event: ClipboardEvent) {
    this.freshFocus = false;
    const input = this.field.nativeElement;
    if (
      event.defaultPrevented ||
      input.disabled ||
      input.readOnly ||
      input.selectionStart !== 0 ||
      input.selectionEnd !== input.value.length
    )
      return;
    const value = dateDisplay(event.clipboardData?.getData("text") ?? "");
    if (value === null) return;
    event.preventDefault();
    this.update({ value, caret: value.length }, "insertFromPaste");
  }

  private applyKey(key: string, first: boolean) {
    const input = this.field.nativeElement;
    const { selectionStart, selectionEnd } = input;
    if (
      input.disabled ||
      input.readOnly ||
      selectionStart === null ||
      selectionEnd === null
    )
      return false;
    // A first digit after keyboard focus overwrites the day, even when the
    // browser automatically selected the whole value. Preserve partial
    // selections, including those applied programmatically after focus.
    const partialSelection =
      selectionStart !== selectionEnd &&
      (selectionStart !== 0 || selectionEnd !== input.value.length);
    const startAtDay =
      first &&
      !partialSelection &&
      /^\d$/.test(key) &&
      /^\d{2}\/\d{2}\/\d{4}$/.test(input.value);
    const edit = editDate(
      input.value,
      startAtDay ? 0 : selectionStart,
      startAtDay ? 0 : selectionEnd,
      key,
    );
    if (!edit) return false;
    const inputType =
      key === "Backspace"
        ? "deleteContentBackward"
        : key === "Delete"
          ? "deleteContentForward"
          : "insertText";
    this.update(edit, inputType);
    return true;
  }

  private update(edit: DateEdit, inputType: string) {
    const input = this.field.nativeElement;
    if (input.value !== edit.value) {
      input.value = edit.value;
      // Use the ordinary input event so Material and the existing Angular form
      // process the same text and preserve all normal date/range validation.
      input.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType }),
      );
    }
    input.setSelectionRange(edit.caret, edit.caret);
  }
}
