"use client";
import { Select, Option, Field } from "./material";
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
        <Select name="hours" defaultValue={current?.offline_hours ?? 72}>
          <Option value="24">24 horas</Option>
          <Option value="72">72 horas</Option>
          {owner && <Option value="168">7 días</Option>}
        </Select>
      </label>
      <label>
        <Field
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
        <Field
          type="datetime-local"
          name="end"
          disabled={permanent}
          required={!permanent}
        />
      </label>
      {owner && (
        <label>
          <Field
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
