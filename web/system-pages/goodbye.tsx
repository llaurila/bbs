import type { ReactNode } from "react";
import type { PageContext } from "../page-context.js";
import { Key } from "../terminal.js";

export function goodbyePage({ config, run, connect }: PageContext): ReactNode {
  return (
    <>
      <p>Disconnected from {config.name}. Thanks for calling!</p>
      <Key k="R" action={() => run(connect)}>
        Reconnect
      </Key>
    </>
  );
}
