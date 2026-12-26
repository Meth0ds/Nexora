export const environment = {
  development: true,
  openTestPage(): boolean {
    if (location.pathname !== "/__tests/reports") return false;
    void Promise.all([
      import("./reportDocument"),
      import("./preview"),
      import("./report-data"),
    ]).then(([reports, fixtures, data]) =>
      Object.assign(window, {
        __reportTest: { ...reports, ...fixtures, ...data },
      }),
    );
    return true;
  },
};
