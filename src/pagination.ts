import { MatPaginatorIntl } from "@angular/material/paginator";

export function pagination() {
  const intl = new MatPaginatorIntl();
  intl.nextPageLabel = "Página siguiente";
  intl.previousPageLabel = "Página anterior";
  intl.getRangeLabel = (page, size, total) =>
    total
      ? page * size +
        1 +
        "–" +
        Math.min((page + 1) * size, total) +
        " de " +
        total
      : "0 de 0";
  return intl;
}
