import type { ReactNode } from "react";
import type { PageContext, SystemScreen } from "../page-context.js";
import { Key } from "../terminal.js";

type MainMenuScreen = Extract<SystemScreen, { title: "Main menu" }>;

export function mainMenuPage(
  {
    user,
    previous,
    config,
    about,
    boards,
    areas,
    go,
    run,
    api,
    channel,
    setHome,
  }: PageContext,
  screen: MainMenuScreen,
): ReactNode {
  return (
    <>
      <h2>Welcome, {user!.nickname}!</h2>
      <p>
        Last visit : {previous}
        <br />
        New messages : {screen.boards?.reduce((n, b) => n + b.unread, 0) ?? "—"}
      </p>
      {config.motd && <p className="plain">{config.motd}</p>}
      <nav className="menu">
        <Key k="M" action={() => boards()}>
          Message boards
        </Key>
        <Key k="F" action={areas}>
          File areas
        </Key>
        <Key k="S" action={() => boards(true)}>
          Scan for new messages
        </Key>
        <Key k="U" action={() => go({ title: "User settings" })}>
          User settings
        </Key>
        {about}
        <Key
          k="G"
          action={() =>
            run(async () => {
              await api("logout", {});
              channel.current?.postMessage("changed");
              setHome({ config, user: null });
              go({ title: "Goodbye" });
            })
          }
        >
          Goodbye
        </Key>
      </nav>
    </>
  );
}
