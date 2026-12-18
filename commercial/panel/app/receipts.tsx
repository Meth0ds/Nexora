"use client";
import { useRef, useState } from "react";
import { ReceiptText, X } from "./symbols";
import { rpc, date, type Receipt } from "./client";
import { Button, Dialog, Progress, type DialogHandle } from "./material";

export function Receipts({ inspect }: { inspect: (id: string) => void }) {
  const modal = useRef<DialogHandle>(null);
  const [items, setItems] = useState<Receipt[]>(),
    [error, setError] = useState("");
  async function refresh() {
    setError("");
    setItems(undefined);
    try {
      setItems((await rpc("receipts", {})).items);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <>
      <Button
        onClick={() => {
          void modal.current?.show();
          void refresh();
        }}
      >
        <ReceiptText size={18} />
        Mis cambios
      </Button>
      <Dialog
        ref={modal}
        aria-labelledby="receipts-title"
        onClose={() => setItems(undefined)}
      >
        <div className="line">
          <h2 id="receipts-title">Mis cambios confirmados</h2>
          <Button
            aria-label="Cerrar cambios"
            onClick={() => modal.current?.close()}
          >
            <X />
          </Button>
        </div>
        <p>
          Últimas 20 operaciones confirmadas. Una operación ausente aún podría
          estar en curso.
        </p>
        {error ? (
          <p role="alert">{error}</p>
        ) : !items ? (
          <Progress />
        ) : !items.length ? (
          <p>Sin operaciones confirmadas.</p>
        ) : (
          items.map((r) => (
            <article key={r.op}>
              <b>
                {r.id
                  ? "Licencia · " + r.id.slice(0, 8)
                  : "Administración de operadores"}
              </b>
              <small>
                {date(r.created_at)} · Revisión {r.revision}
              </small>
              <small>Operación · {r.op}</small>
              {r.id && (
                <Button
                  onClick={() => {
                    modal.current?.close();
                    inspect(r.id!);
                  }}
                >
                  Ver licencia
                </Button>
              )}
            </article>
          ))
        )}
        <Button onClick={refresh}>Actualizar cambios</Button>
      </Dialog>
    </>
  );
}
