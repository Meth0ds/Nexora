"use client";
import { lazy, Suspense, useState, type ComponentProps } from "react";
import { Button, Progress } from "./material";
import { Activity } from "./symbols";
const MonitoringDialog = lazy(() => import("./monitoring"));
export function Monitoring(
  props: Omit<ComponentProps<typeof MonitoringDialog>, "close">,
) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Activity size={17} />
        Supervisión
      </Button>
      {open && (
        <Suspense fallback={<Progress compact />}>
          <MonitoringDialog {...props} close={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
