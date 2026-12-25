import type { ReactNode } from "react";
import type { User } from "../../src/core/types.js";
import { text, type PageContext, type SystemScreen } from "../page-context.js";
import { Fields } from "../terminal.js";
import { CookiePolicy } from "./welcome.js";

export function accountPage(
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

