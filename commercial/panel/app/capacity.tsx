"use client";
import { ChipSet, Field } from "./material";
import { useState, createElement } from "react";
import { date, type License, type Device } from "./client";

function projection(devices: Device[], limit: number, retire: string[] = []) {
  const selected = new Set(retire);
  let active = 0;
  const deadlines: number[] = [];

  for (const device of devices) {
    if (device.state === "active" && !selected.has(device.id)) active++;
    else if (device.state === "retiring" || selected.has(device.id)) {
      if (device.reserved && device.held_until)
        deadlines.push(Date.parse(device.held_until));
    }
  }
  const used = active + deadlines.length;
  const excess = used - limit;
  deadlines.sort((a, b) => a - b);
  const effective = deadlines[excess - 1];
  return {
    active,
    reserved: deadlines.length,
    available: Math.max(0, limit - used),
    effective: effective ? new Date(effective).toISOString() : null,
  };
}

export function Consequences({
  devices,
  kind,
}: {
  devices: Device[];
  kind: string;
}) {
  const active = devices.filter((d) => d.state === "active").length;
  const pending = devices.filter((d) => d.state === "pending").length;
  const latest = devices.reduce<string | null>(
    (end, d) =>
      d.reserved && d.held_until && (!end || d.held_until > end)
        ? d.held_until
        : end,
    null,
  );
  return (
    <div className="capacity">
      <b>
        {active} {active === 1 ? "equipo activo" : "equipos activos"}
      </b>
      <p>
        {kind === "suspend"
          ? "Se pausarán las renovaciones hasta reanudar la licencia."
          : "La revocación es definitiva. Los equipos no podrán renovar."}
      </p>
      <p>
        Se anularán las invitaciones sin usar
        {pending ? " y las solicitudes pendientes (" + pending + ")" : ""}.
      </p>
      <small>
        {latest
          ? "Último permiso sin conexión registrado hasta " + date(latest)
          : "No hay permisos sin conexión vigentes en la última consulta."}
      </small>
    </div>
  );
}
export function Capacity({
  license,
  devices,
  filter,
  onFilter,
}: {
  license: License;
  devices: Device[];
  filter: string;
  onFilter: (value: string) => void;
}) {
  const plan = projection(devices, license.target_seats ?? license.seats);
  return (
    <div className="capacity">
      <div className="line">
        <strong>Plazas</strong>
        <strong>
          {plan.available} de {license.target_seats ?? license.seats} libres
        </strong>
      </div>
      <div className="segments" aria-hidden="true">
        {[
          plan.active,
          plan.reserved,
          Math.max(0, license.seats - plan.active - plan.reserved),
        ].map(
          (count, index) =>
            count > 0 && (
              <span
                key={index}
                className={["occupied", "reserved", "available"][index]}
                style={{ flex: count }}
              >
                {Array.from(
                  { length: license.seats <= 12 ? count : 1 },
                  (_, n) => (
                    <i key={n} />
                  ),
                )}
              </span>
            ),
        )}
      </div>
      <div>
        <b>{plan.active}</b> en uso · <b>{plan.reserved}</b> en reserva ·{" "}
        <b>{plan.available}</b> libres por cupo
      </div>
      <div className="seat-filter">
        <ChipSet label="Filtrar equipos">
          {["Todos", "En uso", "Reservados", "Pendientes"].map((label, i) =>
            createElement("md-filter-chip", {
              key: label,
              label,
              selected: filter === label,
              onClick: (event: Event) => {
                if (label === "Todos" && filter === label)
                  event.preventDefault();
                onFilter(filter === label ? "Todos" : label);
              },
              disabled:
                (i === 1 && !plan.active) ||
                (i === 2 && !plan.reserved) ||
                (i === 3 && !license.pending),
            }),
          )}
        </ChipSet>
      </div>
      {license.target_seats && (
        <small>
          {plan.effective
            ? "Reducción prevista para el " + date(plan.effective)
            : "Reducción pendiente de confirmación"}
        </small>
      )}
    </div>
  );
}

export function Resize({
  license,
  devices,
  owner,
}: {
  license: License;
  devices: Device[];
  owner: boolean;
}) {
  const initial = license.target_seats ?? license.seats;
  const [limit, setLimit] = useState(initial);
  const [selected, setSelected] = useState<string[]>([]);
  const active = devices.filter((d) => d.state === "active");
  const required = Math.max(0, active.length - limit);
  const plan = projection(devices, limit, selected);
  const remaining = required - selected.length;
  const valid = Number.isInteger(limit) && limit > 0 && limit <= 10000;
  return (
    <>
      <label>
        Plazas
        <Field
          type="number"
          name="seats"
          min={owner ? 1 : license.seats}
          max={owner ? 10000 : 25}
          defaultValue={initial}
          required
          onChange={(event) => {
            setLimit(event.target.valueAsNumber);
            setSelected([]);
          }}
        />
      </label>
      {owner && valid && required > 0 && (
        <fieldset className="retire-list">
          <legend>
            Selecciona {required} {required === 1 ? "equipo" : "equipos"} para
            retirar
          </legend>
          {active.map((d) => {
            const checked = selected.includes(d.id);
            return (
              <label key={d.id}>
                <Field
                  name="retire"
                  type="checkbox"
                  value={d.id}
                  checked={checked}
                  disabled={!remaining && !checked}
                  onChange={() =>
                    setSelected(
                      checked
                        ? selected.filter((id) => id !== d.id)
                        : [...selected, d.id],
                    )
                  }
                />
                <span>
                  {d.alias} · {d.id.slice(0, 8)}
                  <small>
                    {d.reserved
                      ? "Reserva hasta " + date(d.held_until)
                      : "Sin permiso vigente"}
                  </small>
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
      {valid && (
        <div className="capacity" role="status">
          <b>
            {initial} → {limit} plazas
          </b>
          {remaining > 0 ? (
            <p>
              Falta seleccionar {remaining}{" "}
              {remaining === 1 ? "equipo" : "equipos"}.
            </p>
          ) : (
            <>
              <p>
                {plan.active} en uso · {plan.reserved} en reserva ·{" "}
                {plan.available} libres por cupo
              </p>
              <small>
                {plan.effective
                  ? "Reducción prevista para el " + date(plan.effective)
                  : "El cambio se aplicará al confirmar."}
              </small>
            </>
          )}
        </div>
      )}
    </>
  );
}
