import type { ReactNode } from "react";
import { Key } from "../terminal.js";
import type { PageContext } from "../page-context.js";

export function maintenancePage({ run, connect }: PageContext): ReactNode {
  return (
    <>
      <p>Maintenance in progress.</p>
      <Key k="R" action={() => run(connect)}>
        Reconnect
      </Key>
    </>
  );
}
