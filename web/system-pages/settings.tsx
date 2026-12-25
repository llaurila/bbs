import type { ReactNode } from "react";
import type { PageContext } from "../page-context.js";
import { Key } from "../terminal.js";

export function settingsPage({ user, previous, quit, go }: PageContext): ReactNode {
  return (
    <>
      <p>
        Nickname : {user!.nickname}
        <br />
        Last visit : {previous}
      </p>
      <nav>
        <Key k="P" action={() => go({ title: "Change password" })}>
          Change password
        </Key>
        {quit}
      </nav>
    </>
  );
}
