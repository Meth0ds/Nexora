"use client";
import { createElement, useEffect, useState, type ReactNode } from "react";
import "@material/web/button/filled-button.js";
import "@material/web/labs/card/filled-card.js";
import "@material/web/button/filled-tonal-button.js";
import "@material/web/progress/linear-progress.js";
import "@material/web/progress/circular-progress.js";
import "@material/web/textfield/outlined-text-field.js";
import "@material/web/switch/switch.js";
import { Laptop, Moon, Sun } from "./symbols";
import { useRef, type ComponentProps, type ChangeEvent } from "react";
import "@material/web/button/text-button.js";
import "@material/web/iconbutton/icon-button.js";
import type { MdDialog } from "@material/web/dialog/dialog.js";

export function Action({
  children,
  disabled,
  onClick,
  tonal = false,
  submit = false,
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  tonal?: boolean;
  submit?: boolean;
}) {
  return createElement(
    tonal ? "md-filled-tonal-button" : "md-filled-button",
    { disabled: !!disabled, type: submit ? "submit" : "button", onClick },
    children,
  );
}
export function Filter({
  label,
  selected,
  onClick,
  children,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return createElement(
    "md-filter-chip",
    {
      label,
      selected,
      onClick: (e: Event) => {
        if (selected) e.preventDefault();
        onClick();
      },
    },
    <span slot="icon">{children}</span>,
  );
}
export function Progress({ compact = false }: { compact?: boolean }) {
  return createElement(
    compact ? "md-circular-progress" : "md-linear-progress",
    { indeterminate: true, "aria-label": "Cargando" },
  );
}
export function SearchField({
  value,
  onInput,
}: {
  value: string;
  onInput: (s: string) => void;
}) {
  return createElement("md-outlined-text-field", {
    type: "search",
    label: "Buscar",
    placeholder: "Cliente, referencia o equipo",
    value,
    onInput: (e: Event) =>
      onInput((e.target as HTMLInputElement).value.slice(0, 100)),
  });
}
export function ChipSet({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return createElement("md-chip-set", { "aria-label": label }, children);
}
function preference(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}
export function Appearance() {
  const [theme, setTheme] = useState(() => preference("nx-theme", "system"));
  const [dense, setDense] = useState(() => preference("nx-dense", "0") === "1");
  useEffect(() => {
    const system = matchMedia("(prefers-color-scheme: dark)");
    const sync = () =>
      (document.documentElement.dataset.theme =
        theme === "system" ? (system.matches ? "dark" : "light") : theme);
    sync();
    system.addEventListener("change", sync);
    document.documentElement.dataset.dense = String(dense);
    try {
      localStorage.setItem("nx-theme", theme);
      localStorage.setItem("nx-dense", dense ? "1" : "0");
    } catch {
      /* session only */
    }
    return () => system.removeEventListener("change", sync);
  }, [theme, dense]);
  const Icon = theme === "dark" ? Moon : theme === "light" ? Sun : Laptop;
  return (
    <div className="appearance">
      <Button
        title="Cambiar tema"
        aria-label={
          "Cambiar tema · " +
          { dark: "Oscuro", light: "Claro", system: "Sistema" }[theme]
        }
        onClick={() =>
          setTheme(
            theme === "system"
              ? "light"
              : theme === "light"
                ? "dark"
                : "system",
          )
        }
      >
        <Icon size={19} />
      </Button>
      <label title="Vista compacta">
        {createElement("md-switch", {
          selected: dense,
          "aria-label": "Vista compacta",
          onInput: () => setDense(!dense),
        })}
        <span>Compacta</span>
      </label>
    </div>
  );
}

export type DialogHandle = MdDialog;
export function Dialog({
  children,
  onClose,
  onCancel,
  ...props
}: Omit<ComponentProps<"dialog">, "ref" | "onCancel" | "onClose"> & {
  ref: React.Ref<MdDialog>;
  onClose?: () => void;
  onCancel?: (e: Event) => void;
}) {
  const title = props["aria-labelledby"];
  useEffect(() => {
    const heading = title ? document.getElementById(title) : null;
    const host = heading?.closest("md-dialog");
    if (host) host.ariaLabel = heading?.textContent ?? "";
  }, [title, children]);
  return createElement(
    "md-dialog",
    {
      ...props,
      quick:
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      onclosed: onClose,
      oncancel: onCancel,
    },
    <div slot="content" className="dialog-content">
      {children}
    </div>,
  );
}
export function LicenseList({ children }: { children: ReactNode }) {
  return createElement(
    "md-list",
    { "aria-label": "Licencias encontradas" },
    children,
  );
}
export function LicenseRow({
  active,
  children,
  onClick,
}: {
  active: boolean;
  children: ReactNode;
  onClick: () => void;
}) {
  return createElement(
    "md-list-item",
    {
      type: "button",
      className: "item",
      "data-active": String(active),
      onClick,
    },
    children,
    active && <span className="sr-only">Licencia seleccionada</span>,
  );
}
export function Button({
  className,
  children,
  type,
  onClick,
  ...props
}: ComponentProps<"button">) {
  const tag =
    className === "primary" || className === "danger"
      ? "md-filled-button"
      : props["aria-label"] && !Array.isArray(children)
        ? "md-icon-button"
        : "md-text-button";
  return createElement(
    tag,
    {
      ...props,
      className,
      onClick,
      type: type ?? (onClick ? "button" : "submit"),
    },
    children,
  );
}
function useLabel() {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    const label = el?.closest("label");
    if (!el || !label || el.ariaLabel) return;
    const title = Array.from(label.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join(" ")
      .trim();
    el.ariaLabel =
      title || label.querySelector("span")?.textContent?.trim() || "";
  }, []);
  return ref;
}
export function Field({
  defaultValue,
  onChange,
  value,
  type,
  ...rest
}: ComponentProps<"input">) {
  const [initial] = useState(defaultValue);
  const check = type === "checkbox";
  const ref = useLabel();
  return createElement(check ? "md-checkbox" : "md-outlined-text-field", {
    ...rest,
    ref,
    ...(check ? {} : { type: type ?? "text" }),
    value: value ?? initial ?? (check ? "on" : ""),
    onInput: (e: ChangeEvent<HTMLInputElement>) => onChange?.(e),
  });
}
export function Select({
  children,
  defaultValue,
  value,
  onChange,
  ...rest
}: ComponentProps<"select">) {
  const [initial] = useState(defaultValue);
  return createElement(
    "md-outlined-select",
    {
      ...rest,
      ref: useLabel(),
      value: String(value ?? initial ?? ""),
      onchange: (e: ChangeEvent<HTMLSelectElement>) => onChange?.(e),
    },
    children,
  );
}
export function Option({ children, value }: ComponentProps<"option">) {
  return createElement(
    "md-select-option",
    { value: String(value) },
    <span slot="headline">{children}</span>,
  );
}
export function Tabs({
  tabs,
  value,
  onChange,
}: {
  tabs: string[];
  value: string;
  onChange: (t: string) => void;
}) {
  return createElement(
    "md-tabs",
    {
      activeTabIndex: tabs.indexOf(value),
      onchange: (e: Event) =>
        onChange(
          tabs[
            (e.target as HTMLElement & { activeTabIndex: number })
              .activeTabIndex
          ],
        ),
    },
    tabs.map((t) =>
      createElement("md-primary-tab", { key: t, active: value === t }, t),
    ),
  );
}

export function BackLink({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return createElement(
    "md-text-button",
    { className: "back-to-list", href: "#license-list-title", onClick },
    children,
  );
}

export function Card({ children, ...props }: ComponentProps<"section">) {
  return createElement(
    "md-filled-card",
    { role: "region", ...props },
    children,
  );
}
