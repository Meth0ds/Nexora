import { MATERIAL_ANIMATIONS } from "@angular/material/core";
import { MatDatepickerIntl } from "@angular/material/datepicker";

function spanishCalendar() {
  return Object.assign(new MatDatepickerIntl(), {
    calendarLabel: "Calendario",
    openCalendarLabel: "Abrir calendario",
    closeCalendarLabel: "Cerrar calendario",
    prevMonthLabel: "Mes anterior",
    nextMonthLabel: "Mes siguiente",
    prevYearLabel: "Año anterior",
    nextYearLabel: "Año siguiente",
    prevMultiYearLabel: "24 años anteriores",
    nextMultiYearLabel: "24 años siguientes",
    switchToMonthViewLabel: "Elegir día",
    switchToMultiYearViewLabel: "Elegir mes y año",
    startDateLabel: "Fecha inicial",
    endDateLabel: "Fecha final",
    formatYearRangeLabel: (start: string, end: string) =>
      `De ${start} a ${end}`,
  });
}

// Keep the picker module with the controls that actually open a calendar.
export const calendarProviders = [
  { provide: MatDatepickerIntl, useFactory: spanishCalendar },
  // Material ignores close requests during its opening animation.
  { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
];
