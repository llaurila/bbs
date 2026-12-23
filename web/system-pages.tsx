import type { ReactNode } from "react";
import type { User } from "../src/core/types.js";
import { Fields, Key } from "./terminal.js";
import { text, type PageContext, type SystemScreen } from "./page-context.js";

export function systemPage(ctx: PageContext, screen: SystemScreen): ReactNode {
  const {
    config,
    user,
    title,
    go,
    setHome,
    channel,
    api,
    run,
    connect,
    boards,
    areas,
    quit,
    welcome,
    about,
    previous,
  } = ctx;
  switch (screen.title) {
    case "Maintenance":
      return (
        <>
          <p>Maintenance in progress.</p>
          <Key k="R" action={() => run(connect)}>
            Reconnect
          </Key>
        </>
      );
    case "Welcome":
      return (
        <>
          <div className="greeting">{config.welcome}</div>
          <div className="plain">{config.description}</div>
          <nav className="access">
            <Key k="L" action={() => go({ title: "Sign in" })}>
              Login
            </Key>
            {config.registration && (
              <Key k="R" action={() => go({ title: "Register" })}>
                Register
              </Key>
            )}
            {about}
          </nav>
          <div className="prompt">
            Your choice <b>:</b> <span aria-hidden="true">█</span>
          </div>
        </>
      );
    case "About":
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
    case "Goodbye":
      return (
        <>
          <p>Disconnected from {config.name}. Thanks for calling!</p>
          <Key k="R" action={() => run(connect)}>
            Reconnect
          </Key>
        </>
      );
    case "Register":
    case "Sign in":
    case "Change password": {
      const register = screen.title === "Register",
        change = screen.title === "Change password";
      const sign = screen.title === "Sign in" ? screen : undefined;
      return (
        <Fields
          label={title}
          back={change ? () => go({ title: "User settings" }) : welcome}
          submit={(data) =>
            run(async () => {
              const nickname = text(data, "nickname"),
                password = text(data, "password");
              if (change) {
                await api("password", {
                  current: text(data, "current"),
                  password,
                });
                channel.current?.postMessage("changed");
                setHome({ config, user: null });
                go({
                  title: "Sign in",
                  notice: "Password changed. Sign in again.",
                });
                return;
              }
              if (register) {
                await api("register", {
                  nickname,
                  password,
                  realName: text(data, "realName"),
                });
                go({
                  title: "Sign in",
                  nickname,
                  notice: "Account created. Sign in to continue.",
                });
                return;
              }
              const actor = await api<User>("login", { nickname, password });
              channel.current?.postMessage("changed");
              setHome({ config, user: actor });
              go({ title: "Main menu" });
              go({
                title: "Main menu",
                boards: await api("boards", undefined, actor.id),
              });
            })
          }
        >
          {sign?.notice && <p role="status">{sign.notice}</p>}
          {change ? (
            <label>
              Current password
              <input
                name="current"
                autoComplete="current-password"
                type="password"
                required
              />
            </label>
          ) : (
            <label>
              Nickname
              <input
                name="nickname"
                autoComplete="username"
                required
                defaultValue={sign?.nickname}
                maxLength={32}
              />
            </label>
          )}
          {register && (
            <label>
              Real name (private)
              <input
                name="realName"
                autoComplete="name"
                required
                maxLength={120}
              />
            </label>
          )}
          <label>
            {change ? "New password" : "Password"}
            <input
              data-start={sign?.nickname ? "" : undefined}
              name="password"
              type="password"
              autoComplete={sign ? "current-password" : "new-password"}
              required
              maxLength={256}
            />
          </label>
          {!sign && (
            <small>At least 8 characters, up to 256 UTF-8 bytes.</small>
          )}
        </Fields>
      );
    }
    case "Main menu":
      return (
        <>
          <h2>Welcome, {user!.nickname}!</h2>
          <p>
            Last visit : {previous}
            <br />
            New messages :{" "}
            {screen.boards?.reduce((n, b) => n + b.unread, 0) ?? "—"}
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
    case "User settings":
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
}
