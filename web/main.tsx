import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import type {
  Area,
  Board,
  Home,
  Message,
  Theme,
  ThemeColors,
} from "../src/core/types.js";
import { Banner } from "./banner.js";
import { request, Failure, Key, useKeys } from "./terminal.js";
import { areaPage } from "./area-pages.js";
import { filePage } from "./file-pages.js";
import { messagePage } from "./message-pages.js";
import { systemPage } from "./system-pages/index.js";
import {
  filesPath,
  path,
  type AreaScreen,
  type FileScreen,
  type Index,
  type MessageScreen,
  type Overview,
  type PageContext,
  type Screen,
} from "./page-context.js";
import "./style.css";

const paletteVariables = {
  background: "--background",
  surface: "--surface",
  text: "--text",
  border: "--border",
  primary: "--primary",
  hotkey: "--hotkey",
  bar: "--bar",
  barText: "--bar-text",
  footerText: "--footer-text",
  bright: "--bright",
  success: "--success",
  greeting: "--greeting",
  action: "--action",
  highlight: "--highlight",
  muted: "--muted",
  input: "--input",
  separator: "--separator",
  error: "--error",
} satisfies Record<keyof ThemeColors, string>;

const paletteEntries = Object.entries(paletteVariables) as Array<
  [keyof ThemeColors, string]
>;

function themeColors(theme: Theme | null | undefined) {
  if (!theme || theme.version !== 1 || !theme.colors) return null;
  const values: Array<readonly [string, string]> = [];
  for (const [field, variable] of paletteEntries) {
    const value = theme.colors[field];
    if (!/^#[0-9a-f]{6}$/i.test(value)) return null;
    values.push([variable, value]);
  }
  return values;
}

function applyTheme(theme: Theme | null | undefined) {
  const root = document.documentElement;
  for (const [, variable] of paletteEntries)
    root.style.removeProperty(variable);
  for (const [variable, value] of themeColors(theme) ?? [])
    root.style.setProperty(variable, value);
}

function Clock({ zone }: { zone: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 10000);
    return () => clearInterval(timer);
  }, []);
  return (
    <time>
      {now.toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: zone,
        timeZoneName: "short",
      })}
    </time>
  );
}

function renderScreen(ctx: PageContext, screen: Screen): ReactNode {
  switch (screen.title) {
    case "Welcome":
    case "Goodbye":
    case "Register":
    case "User settings":
    case "Change password":
    case "About":
    case "Maintenance":
    case "Sign in":
    case "Main menu":
      return systemPage(ctx, screen);
    default:
      return renderContentScreen(ctx, screen);
  }
}

function renderContentScreen(
  ctx: PageContext,
  screen: AreaScreen | MessageScreen | FileScreen,
): ReactNode {
  switch (screen.title) {
    case "Message boards":
    case "New messages":
    case "File areas":
      return areaPage(ctx, screen);
    case "Message list":
    case "Reader":
    case "Go to message":
    case "New message":
    case "Reply":
      return messagePage(ctx, screen);
    case "Files":
    case "File details":
    case "Upload file":
      return filePage(ctx, screen);
  }
}

function App() {
  const [home, setHome] = useState<Home>();
  const [screen, go] = useState<Screen>({ title: "Welcome" });
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const interrupted = useRef<Element | null>(null);
  const [error, setError] = useState("");
  const [refreshToken, setRefreshToken] = useState(0);
  useKeys(busy);
  const config = home?.config;
  const user = home?.user;
  function api<T>(path: string, body?: object, actor = user?.id) {
    return request<T>(path, body, actor);
  }
  const channel = useRef<BroadcastChannel | null>(null);
  useLayoutEffect(() => applyTheme(config?.theme), [config?.theme]);
  useEffect(() => {
    if (!("BroadcastChannel" in window)) return;
    const sessions = new BroadcastChannel("bbs-session");
    channel.current = sessions;
    sessions.onmessage = () => window.location.reload();
    return () => sessions.close();
  }, []);
  const title = screen.title;
  // Refresh display settings without remounting an open editor. The server
  // checks policy and credentials on each request regardless of this interval.
  useEffect(() => {
    if (!home) return;
    let current = true;
    const refresh = async () => {
      if (locked.current || document.hidden) return;
      try {
        const data = await request<Home>("home");
        if (!current || locked.current) return;
        if (
          data.user?.id !== home.user?.id ||
          data.config.maintenance !== home.config.maintenance
        ) {
          window.location.reload();
        } else {
          setRefreshToken((token) => token + 1);
          if (JSON.stringify(data.config) !== JSON.stringify(home.config))
            setHome(data);
        }
      } catch {
        /* Keep the current screen on transient connection loss. */
      }
    };
    const timer = setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [home]);
  useEffect(() => {
    document.title = [title, config?.name].filter(Boolean).join(" • ");
  }, [title, config?.name]);
  useLayoutEffect(() => {
    setError("");
    window.scrollTo(0, 0);
    const field =
      document.querySelector<HTMLElement>("form [data-start]") ??
      document.querySelector<HTMLElement>("form input");
    (field ?? document.querySelector("h1"))?.focus({ preventScroll: true });
    if (field instanceof HTMLTextAreaElement)
      field.setSelectionRange(field.value.length, field.value.length);
  }, [screen]);
  useLayoutEffect(() => {
    if (busy) return;
    const prior = interrupted.current;
    interrupted.current = null;
    if (!error) return;
    if (prior instanceof HTMLElement && prior.isConnected)
      prior.focus({ preventScroll: true });
    document
      .querySelector("[role=alert]")
      ?.scrollIntoView({ block: "nearest" });
  }, [error, busy]);

  async function run(task: () => Promise<void>) {
    if (locked.current) return;
    interrupted.current = document.activeElement;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      if (
        user &&
        e instanceof Failure &&
        e.status === 401 &&
        e.message !== "Invalid nickname or password"
      ) {
        setHome({ config: home!.config, user: null });
        go({ title: "Sign in", notice: e.message });
      } else
        setError(
          e instanceof Failure
            ? e.message
            : "Connection failed. Please try again.",
        );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function connect() {
    const data = await api<Home>("home");
    const boards = data.user ? await api<Board[]>("boards") : [];
    setHome(data);
    go(
      data.config.maintenance
        ? { title: "Maintenance" }
        : data.user
          ? { title: "Main menu", boards }
          : { title: "Welcome" },
    );
  }
  useEffect(() => {
    void run(connect);
  }, []);
  function menu() {
    return run(async () =>
      go({ title: "Main menu", boards: await api("boards") }),
    );
  }
  function boards(scan = false) {
    return run(async () =>
      go({
        title: scan ? "New messages" : "Message boards",
        boards: await api<Board[]>("boards"),
      }),
    );
  }
  function areas() {
    return run(async () =>
      go({ title: "File areas", areas: await api("files") }),
    );
  }
  function files(area: Area) {
    return run(async () =>
      go({
        title: "Files",
        directory: { area, files: await api(filesPath(area)) },
      }),
    );
  }
  async function open(index: Index, mode: "list" | "unread" | number) {
    const overview = await api<Overview>(path(index.area));
    const number =
      mode === "unread" ? overview.firstUnread : mode === "list" ? null : mode;
    const message =
      number === null
        ? undefined
        : await api<Message>(path(index.area) + "/read", { number });
    // A Go To may succeed for a number published after the header snapshot.
    if (message && !overview.headers.some((h) => h.number === message.number)) {
      overview.headers.push(message);
      overview.headers.sort((a, b) => a.number - b.number);
    }
    go({
      title: message ? "Reader" : "Message list",
      board: { ...index, ...overview, message },
    });
  }
  function date(value: string) {
    return new Date(value).toLocaleString("en-GB", {
      timeZone: config!.timezone,
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  const quit = (
    <Key k="Q" action={menu}>
      Main menu
    </Key>
  );
  const welcome = () => go({ title: "Welcome" });
  const about = (
    <Key k="A" action={() => go({ title: "About" })}>
      About
    </Key>
  );
  const previous = user?.lastLogin ? date(user.lastLogin) : "First visit";
  function page(): ReactNode {
    if (!config)
      return (
        !busy && (
          <Key k="R" action={() => run(connect)}>
            Retry
          </Key>
        )
      );
    const ctx: PageContext = {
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
      files,
      open,
      date,
      quit,
      welcome,
      about,
      previous,
    };
    return renderScreen(ctx, screen);
  }
  const initial = title === "Welcome" && config;
  return (
    <>
      <header>
        <span className="brand-name">
          <b aria-hidden="true">▂▄▆█</b> {config?.name ?? "BBS"}
        </span>
        <span className="online">
          {config && !config.maintenance ? "● Online" : "○ Offline"}
        </span>
      </header>
      {initial && (
        <Banner
          key={config.bannerRevision}
          name={config.name}
          revision={config.bannerRevision}
          retryToken={refreshToken}
        />
      )}
      <h1
        tabIndex={-1}
        aria-label={initial ? "System access" : config ? title : "Connecting"}
      >
        <span>{initial ? "System access" : config ? title : "Connecting"}</span>
      </h1>
      <section
        key={title}
        className={initial ? "welcome" : ""}
        aria-busy={busy}
      >
        <div inert={busy}>{page()}</div>
        <div role="status">{busy && "Working…"}</div>
        <div role="alert">{error}</div>
      </section>
      <footer>
        <span>↑↓ Navigate &nbsp; ↵ Select</span>
        {config && <Clock zone={config.timezone} />}
      </footer>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
