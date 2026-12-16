"use client";
import { useState } from "react";
import type { License } from "./client";
export function PolicyFields({
  owner,
  current,
}: {
  owner: boolean;
  current?: License;
}) {
  const [automatic, setAutomatic] = useState(current?.manual === false);
  return (
    <>
      <label>
        Tiempo sin conexión
        <select name="hours" defaultValue={current?.offline_hours ?? 72}>
          <option value="24">24 horas</option>
          <option value="72">72 horas</option>
          {owner && <option value="168">7 días</option>}
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          name="automatic"
          checked={automatic}
          onChange={(e) => setAutomatic(e.target.checked)}
        />{" "}
        Aprobar automáticamente
      </label>

      {current?.manual && automatic && (
        <p role="status">
          Se anularán las invitaciones sin usar. Las solicitudes pendientes
          seguirán necesitando aprobación manual.
        </p>
      )}
    </>
  );
}
export function Expiry({ owner }: { owner: boolean }) {
  const [permanent, setPermanent] = useState(false);
  return (
    <>
      <label>
        Fin de vigencia en hora local
        <input
          type="datetime-local"
          name="end"
          disabled={permanent}
          required={!permanent}
        />
      </label>
      {owner && (
        <label>
          <input
            type="checkbox"
            checked={permanent}
            onChange={(e) => setPermanent(e.target.checked)}
          />{" "}
          Sin fecha de caducidad
        </label>
      )}
    </>
  );
}
