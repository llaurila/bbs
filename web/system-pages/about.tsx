import type { ReactNode } from "react";
import type { PageContext } from "../page-context.js";
import { Key } from "../terminal.js";

export function aboutPage({ config, user, quit, welcome }: PageContext): ReactNode {
  return (
    <>
      <h2>{config.name}</h2>
      <p className="plain">{config.description}</p>
      <p>
        SysOp : {config.sysop}
        <br />
        Zone &nbsp;: {config.timezone}
        <br />
        Registration : {config.registration ? "Open" : "Closed"}
      </p>
      {user ? (
        quit
      ) : (
        <Key k="Q" action={welcome}>
          Back
        </Key>
      )}
    </>
  );
}
