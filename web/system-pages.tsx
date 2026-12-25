import type { ReactNode } from "react";
import type { User } from "../src/core/types.js";
import { Fields, Key } from "./terminal.js";
import { text, type PageContext, type SystemScreen } from "./page-context.js";

type MainMenuScreen = Extract<SystemScreen, { title: "Main menu" }>;

export function systemPage(ctx: PageContext, screen: SystemScreen): ReactNode {
  switch (screen.title) {
    case "Maintenance":
      return maintenancePage(ctx);
    case "Welcome":
      return welcomePage(ctx);
    case "About":
      return aboutPage(ctx);
    case "Goodbye":
      return goodbyePage(ctx);
    case "Register":
    case "Sign in":
    case "Change password":
      return accountPage(ctx, screen);
    case "Main menu":
      return mainMenuPage(ctx, screen);
    case "User settings":
      return settingsPage(ctx);
  }
}

function maintenancePage({ run, connect }: PageContext): ReactNode {
  return (
    <>
      <p>Maintenance in progress.</p>
      <Key k="R" action={() => run(connect)}>
        Reconnect
      </Key>
    </>
  );
}

function welcomePage({ config, go, about }: PageContext): ReactNode {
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
      <CookiePolicy returnTo="welcome" />
    </>
  );
}

function CookiePolicy({ returnTo }: { returnTo: "welcome" | "sign in" }) {
  return (
    <details
      className="cookie-policy"
      onToggle={(event) => {
        const close = event.currentTarget.querySelector<HTMLButtonElement>(
          "[data-cookie-close]",
        );
        if (close) close.disabled = !event.currentTarget.open;
      }}
    >
      <summary>Cookie policy</summary>
      <div>
        <h2>Cookie policy</h2>
        <p>
          You can visit the welcome screen without signing in. Registration does
          not create a session or set a session cookie.
        </p>
        <p>
          When you sign in, this BBS sets a session cookie so it can recognise
          your signed-in session. Its name is <code>__Host-bbs</code> in
          production and <code>bbs</code> in development. It is HTTP-only (not
          accessible to JavaScript), uses SameSite Strict and applies to path{" "}
          <code>/</code>. In production it is Secure and sent only over HTTPS.
        </p>
        <p>
          The cookie expires after the session duration configured by the SysOp.
          Use Goodbye to sign out and revoke the session. Signing out or
          changing your password clears the cookie and revokes the session.
          Removing the cookie in your browser stops that browser sending it, but
          does not immediately revoke the server-side session. The BBS may clear
          an existing invalid session cookie when you visit.
        </p>
        <button
          type="button"
          data-cookie-close
          ref={(button) => {
            // Exclude the hidden button from the terminal's arrow-key menu.
            if (button) button.disabled = !button.closest("details")?.open;
          }}
          onClick={(event) => {
            const details = event.currentTarget.closest("details");
            if (!details) return;
            details.open = false;
            event.currentTarget.disabled = true;
            details.querySelector<HTMLElement>("summary")?.focus();
          }}
        >
          Back to {returnTo}
        </button>
      </div>
    </details>
  );
}

function aboutPage({ config, user, quit, welcome }: PageContext): ReactNode {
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

function goodbyePage({ config, run, connect }: PageContext): ReactNode {
  return (
    <>
      <p>Disconnected from {config.name}. Thanks for calling!</p>
      <Key k="R" action={() => run(connect)}>
        Reconnect
      </Key>
    </>
  );
}

function accountPage(
  { config, title, go, setHome, channel, api, run, welcome }: PageContext,
  screen: SystemScreen,
): ReactNode {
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
          <input name="realName" autoComplete="name" required maxLength={120} />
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
      {!sign && <small>At least 8 characters, up to 256 UTF-8 bytes.</small>}
      {sign && (
        <>
          <p>
            By signing in, you consent to this BBS setting and using its session
            cookie.
          </p>
          <CookiePolicy returnTo="sign in" />
        </>
      )}
    </Fields>
  );
}

function mainMenuPage(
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

function settingsPage({ user, previous, quit, go }: PageContext): ReactNode {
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
