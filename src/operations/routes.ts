import type { OperationsComponent } from "./operations.component";
import type { Routes } from "@angular/router";
import { sections, type Period, type Row } from "./model";

export type Destination =
  | string
  | Row
  | { day: string }
  | { target: "compare" | "differences"; period: Period };
export interface WorkspaceContext {
  writable: () => boolean;
  closing: () => boolean;
  recurring: () => number;
  day: () => string;
  open: (target: Destination) => void;
}

export const workspaceRoutes: Routes = [
  { path: "", pathMatch: "full", children: [] },
  ...sections.map(([path]) => ({
    path,
    canDeactivate: [
      (page: OperationsComponent | null) => page?.canLeave() ?? true,
    ],
    loadComponent: () =>
      import("./operations.component").then((m) => m.OperationsComponent),
  })),
  { path: "**", redirectTo: "" },
];
