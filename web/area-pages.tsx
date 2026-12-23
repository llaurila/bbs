import type { ReactNode } from "react";
import type { Area, Board } from "../src/core/types.js";
import { Key } from "./terminal.js";
import { digit, type AreaScreen, type PageContext } from "./page-context.js";

export function areaPage(ctx: PageContext, screen: AreaScreen): ReactNode {
  const { title, files, run, open, quit } = ctx;
  switch (screen.title) {
    case "New messages":
    case "Message boards":
    case "File areas": {
      const scan = screen.title === "New messages";
      const list: (Area | Board)[] =
        screen.title === "File areas"
          ? screen.areas
          : screen.boards.filter((b) => !scan || b.unread);
      return (
        <>
          {!list.length && (
            <p>{scan ? "No new messages." : "No areas available."}</p>
          )}
          <ul>
            {list.map((area, i) => (
              <li key={area.id}>
                <Key
                  k={digit(i)}
                  action={() =>
                    title === "File areas"
                      ? files(area)
                      : run(() => open({ area, scan }, "unread"))
                  }
                >
                  {area.name}
                </Key>
                {"unread" in area && (
                  <strong>
                    {" "}
                    {area.unread} unread / {area.total}
                  </strong>
                )}
                <div className="plain">{area.description}</div>
              </li>
            ))}
          </ul>
          {quit}
        </>
      );
    }
  }
}
