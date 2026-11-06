import { useEffect, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Check,
  FolderOpen,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { api, chooseDirectory, call } from "./api";
import { ErrorMessage } from "./components";
import { parseMoney, today } from "./money";
import type { CashBox, Settings } from "./types";
export default function Setup({
  defaultDirectory,
  onDone,
}: {
  defaultDirectory: string;
  onDone: () => Promise<void>;
}) {
  const [step, setStep] = useState(1);
  const [business, setBusiness] = useState("");
  const [boxes, setBoxes] = useState<CashBox[]>(
    [1, 2, 3, 10, 11].map((n) => ({
      id: String(n),
      name: `Caja ${n}`,
      active: true,
    })),
  );
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState("0,00");
  const [zero, setZero] = useState(false);
  const [directory, setDirectory] = useState(defaultDirectory);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (defaultDirectory)
      setDirectory((current) => current || defaultDirectory);
  }, [defaultDirectory]);
  async function next(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      if (step === 3 && parseMoney(amount, true) === "0" && !zero)
        throw new Error("Confirma que el efectivo inicial es cero.");
      if (step < 4) {
        setStep(step + 1);
        return;
      }
      const settings: Settings = {
        business: business.trim(),
        opening_date: date,
        opening_cents: parseMoney(amount, true),
        backup_dir: directory,
        retention: 30,
        check_updates: true,
      };
      setBusy(true);
      await api.mutate({
        type: "initialize",
        settings,
        boxes,
        confirm_zero: zero,
      });
      await onDone();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="setup-layout">
      <aside className="setup-aside">
        <img src="/app-icon.png" alt="" />
        <span className="eyebrow">NEXORA</span>
        <h1>
          Tu libro de caja.
          <br />
          Todo en su sitio.
        </h1>
        <p>
          Recaudaciones, gastos y un saldo siempre al día, en un mismo lugar.
        </p>
        <div className="setup-promise">
          <ShieldCheck /> Tus datos se guardan en este equipo.
        </div>
      </aside>
      <main className="setup-main">
        <img className="setup-logo" src="/logo.png" alt="Nexora" />
        <div className="step-indicator">
          {[1, 2, 3, 4].map((n) => (
            <span className={n <= step ? "active" : ""} key={n}>
              {n < step ? <Check size={16} /> : n}
            </span>
          ))}
        </div>
        <p className="eyebrow">PASO {step} DE 4</p>
        <h2>
          {
            [
              "",
              "Empecemos por tu negocio",
              "Tus cajas de venta",
              "¿Con cuánto empezamos?",
              "Protege tu información",
            ][step]
          }
        </h2>
        <p className="muted">
          {
            [
              "",
              "Este nombre aparecerá en el libro y en los informes.",
              "Las cajas indican de dónde viene la recaudación.",
              "Indica el efectivo que ya hay en el fondo general.",
              "Nexora hará una copia antes del primer cambio de cada día.",
            ][step]
          }
        </p>
        <form onSubmit={next}>
          <ErrorMessage error={error} />
          {step === 1 && (
            <label>
              Nombre del negocio o del libro
              <input
                autoFocus
                required
                maxLength={200}
                placeholder="Por ejemplo, Mi negocio"
                value={business}
                onChange={(e) => setBusiness(e.target.value)}
              />
            </label>
          )}
          {step === 2 && (
            <div className="setup-boxes">
              {boxes.map((b, i) => (
                <label key={b.id}>
                  Caja {b.id}
                  <input
                    required
                    value={b.name}
                    maxLength={100}
                    onChange={(e) =>
                      setBoxes(
                        boxes.map((box, j) =>
                          j === i ? { ...box, name: e.target.value } : box,
                        ),
                      )
                    }
                  />
                </label>
              ))}
              <p className="help">
                Puedes añadir o desactivar cajas más adelante.
              </p>
            </div>
          )}
          {step === 3 && (
            <>
              <label>
                Fecha de apertura
                <input
                  required
                  type="date"
                  min="1900-01-01"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
              <label>
                Efectivo inicial (€)
                <input
                  required
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={zero}
                  onChange={(e) => setZero(e.target.checked)}
                />
                Confirmo que el efectivo inicial es cero si he indicado 0,00 €.
              </label>
            </>
          )}
          {step === 4 && (
            <>
              <label>
                Carpeta de copias
                <div className="input-action">
                  <input
                    required
                    value={directory}
                    onChange={(e) => setDirectory(e.target.value)}
                  />
                  <button
                    type="button"
                    className="button secondary"
                    onClick={async () => {
                      const path = await chooseDirectory();
                      if (path) setDirectory(path);
                    }}
                  >
                    <FolderOpen size={18} />
                    Elegir
                  </button>
                </div>
              </label>
              <div className="info-panel">
                <Wallet size={22} />
                <div>
                  <strong>Un fondo común, sin complicaciones</strong>
                  <p>
                    Las entradas aumentan el fondo; los gastos y otras salidas
                    lo reducen. Podrás corregir cualquier fecha.
                  </p>
                </div>
              </div>
              <p className="help">
                Para protegerte también de una avería del disco, elige
                preferentemente una unidad independiente.
              </p>
            </>
          )}
          <div className="setup-actions">
            {step > 1 ? (
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => {
                  setStep(step - 1);
                  setError("");
                }}
              >
                Atrás
              </button>
            ) : (
              <span />
            )}
            <button className="button primary" disabled={busy}>
              {busy
                ? "Preparando tu libro…"
                : step === 4
                  ? "Abrir mi libro"
                  : "Continuar"}
              <ArrowRight size={17} />
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
