import type { ReactNode } from "react";
import type { PageContext } from "../page-context.js";
import { Key } from "../terminal.js";

export function welcomePage({ config, go, about }: PageContext): ReactNode {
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

export function CookiePolicy({
  returnTo,
}: {
  returnTo: "welcome" | "sign in";
}) {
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
