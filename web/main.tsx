import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { reply } from "../src/core/reply.js";
import type {
  Area,
  Board,
  FileInfo,
  Header,
  Home,
  Message,
  User,
} from "../src/core/types.js";
import { Banner } from "./banner.js";
import { request, Failure, Fields, Key, useKeys } from "./terminal.js";
import "./style.css";

type Overview = { headers: Header[]; firstUnread: number | null };
type Index = { area: Area; scan: boolean };
type BoardPage = Index & Overview & { message?: Message };
type Directory = { area: Area; files: FileInfo[] };
type Screen =
  | {
      title:
        | "Welcome"
        | "Goodbye"
        | "Register"
        | "User settings"
        | "Change password"
        | "About"
        | "Maintenance";
    }
  | { title: "Sign in"; nickname?: string; notice?: string }
  | { title: "Main menu"; boards?: Board[] }
  | { title: "Message boards" | "New messages"; boards: Board[] }
  | {
      title:
        "Message list" | "Reader" | "Go to message" | "New message" | "Reply";
      board: BoardPage;
    }
  | { title: "File areas"; areas: Area[] }
  | { title: "Files" | "Upload file"; directory: Directory }
  | { title: "File details"; directory: Directory; file: FileInfo };

const num = (n: number) => String(n).padStart(4, "0");
const path = (area: Area) => `boards/${area.id}`;
const filesPath = (area: Area) => `files/${area.id}`;
const digit = (index: number) => (index < 9 ? String(index + 1) : undefined);
const text = (data: FormData, key: string) => String(data.get(key));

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

function App() {
  const [home, setHome] = useState<Home>();
  const [screen, go] = useState<Screen>({ title: "Welcome" });
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const interrupted = useRef<Element | null>(null);
  const [error, setError] = useState("");
  useKeys(busy);
  const config = home?.config;
  const user = home?.user;
  function api<T>(path: string, body?: object) {
    return request<T>(path, body, user?.id);
  }
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (!("BroadcastChannel" in window)) return;
    const sessions = new BroadcastChannel("nightwire-session");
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
        } else if (JSON.stringify(data.config) !== JSON.stringify(home.config))
          setHome(data);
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
                go({ title: "Main menu", boards: await api("boards") });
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
      case "Message list":
      case "Reader":
      case "Go to message":
      case "New message":
      case "Reply": {
        const { board } = screen;
        const { message: m, area, headers, scan } = board;
        const back = () => go({ title: m ? "Reader" : "Message list", board });
        const read = (number: number) => run(() => open(board, number));
        const position = headers.findIndex((h) => h.number === m?.number);
        if (title === "Go to message")
          return (
            <Fields
              back={back}
              label="Read"
              submit={(data) => read(Number(data.get("number")))}
            >
              <label>
                Message number
                <input name="number" type="number" min="1" required />
              </label>
            </Fields>
          );
        if (title === "Reply" || title === "New message") {
          const draft = title === "Reply" ? reply(m!) : undefined;
          return (
            <Fields
              back={back}
              label="Post message"
              submit={(data) =>
                run(async () => {
                  const posted = await api<Message>(path(area), {
                    to: text(data, "to"),
                    subject: text(data, "subject"),
                    body: text(data, "body"),
                    replyTo: draft?.replyTo,
                  });
                  go({
                    title: "Reader",
                    board: {
                      ...board,
                      headers: [...headers, posted],
                      message: posted,
                    },
                  });
                  await open(board, posted.number);
                })
              }
            >
              <p>
                Public in {area.name} {draft && `· Reply to #${draft.replyTo}`}
              </p>
              <label>
                To
                <input
                  name="to"
                  defaultValue={draft?.to ?? "All"}
                  required
                  maxLength={32}
                />
              </label>
              <label>
                Subject
                <input
                  name="subject"
                  defaultValue={draft?.subject}
                  required
                  maxLength={120}
                />
              </label>
              <label>
                Body (up to {config.maxMessageLength} characters)
                <textarea
                  data-start={draft ? "" : undefined}
                  name="body"
                  rows={9}
                  defaultValue={draft?.body}
                  required
                  maxLength={config.maxMessageLength}
                />
              </label>
            </Fields>
          );
        }
        const jump = (key: string, label: string, h?: Header) => (
          <Key
            k={key}
            disabled={!h || h.number === m?.number}
            action={() => h && read(h.number)}
          >
            {label}
          </Key>
        );
        return (
          <>
            {m ? (
              <article>
                <h2>
                  Message #{num(m.number)} of{" "}
                  {num(headers.at(-1)?.number ?? m.number)}
                </h2>
                <div className="plain">
                  {`Area    : ${area.name}\nDate    : ${date(m.date)}\nFrom    : ${m.from}\nTo      : ${m.to}\nSubject : ${m.subject}`}
                  {m.replyTo && `\nReply to: #${m.replyTo}`}
                </div>
                <pre>{m.body}</pre>
              </article>
            ) : (
              <>
                <h2>{area.name}</h2>
                {!headers.length ? (
                  <p>No messages yet.</p>
                ) : (
                  board.firstUnread === null && <p>No unread messages.</p>
                )}
                <ul>
                  {headers.map((h, i) => (
                    <li key={h.number}>
                      <Key k={digit(i)} action={() => read(h.number)}>
                        #{num(h.number)} {h.subject}
                      </Key>
                      <div>
                        {h.from} → {h.to} · {date(h.date)}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <nav>
              {m && (
                <>
                  {jump("N", "Next", headers[position + 1])}
                  {jump("P", "Prev", headers[position - 1])}
                  <Key k="R" action={() => go({ title: "Reply", board })}>
                    Reply
                  </Key>
                </>
              )}
              <Key k="G" action={() => go({ title: "Go to message", board })}>
                Go to
              </Key>
              {m && (
                <Key k="L" action={() => run(() => open(board, "list"))}>
                  List
                </Key>
              )}
              <Key k="Q" action={() => boards(scan)}>
                Quit
              </Key>
              {jump("F", "First", headers[0])}
              {jump("E", "Last", headers.at(-1))}
              <Key k="U" action={() => run(() => open(board, "unread"))}>
                First unread
              </Key>
              <Key k="W" action={() => go({ title: "New message", board })}>
                Write
              </Key>
              <Key
                k="A"
                action={() =>
                  run(async () => {
                    await api(path(area) + "/mark", {});
                    await open(board, "list");
                  })
                }
              >
                Mark all read
              </Key>
            </nav>
          </>
        );
      }
      case "Files":
      case "File details":
      case "Upload file": {
        const { directory } = screen;
        const { area, files: entries } = directory;
        const back = () => go({ title: "Files", directory });
        if (screen.title === "Upload file")
          return (
            <Fields
              back={back}
              label="Upload"
              submit={(data) =>
                run(async () => {
                  const file = data.get("file") as File;
                  if (file.size > config.maxUploadBytes)
                    throw new Failure("File too large", 413);
                  const query = new URLSearchParams({
                    filename: file.name,
                    description: text(data, "description"),
                  });
                  const info = await api<FileInfo>(
                    filesPath(area) + "?" + query,
                    file,
                  );
                  go({
                    title: "File details",
                    directory: { area, files: [...entries, info] },
                    file: info,
                  });
                })
              }
            >
              <p>
                {area.name} · Limit {config.maxUploadBytes.toLocaleString()}{" "}
                bytes
              </p>
              <label>
                File
                <input name="file" type="file" required />
              </label>
              <label>
                Description
                <input name="description" maxLength={500} />
              </label>
            </Fields>
          );
        if (screen.title === "File details") {
          const { file } = screen;
          return (
            <>
              <h2>{file.filename}</h2>
              <p className="plain">{file.description}</p>
              <p>
                Size : {file.size.toLocaleString()} bytes
                <br />
                Uploaded : {date(file.date)} by {file.uploader}
                <br />
                Checksum : {file.checksum}
              </p>
              <nav>
                <a
                  aria-keyshortcuts="D"
                  href={`/api/${filesPath(area)}/${file.id}`}
                  download={file.filename}
                >
                  <kbd aria-hidden="true">[D]</kbd>Download
                </a>
                <Key k="Q" action={() => files(area)}>
                  Back
                </Key>
              </nav>
            </>
          );
        }
        return (
          <>
            <h2>{area.name}</h2>
            {entries.length ? (
              <>
                <div className="columns">
                  <span>Filename</span>
                  <span>Bytes</span>
                  <span>Date</span>
                  <span>Description</span>
                </div>
                {entries.map((file, i) => (
                  <div className="columns entry" key={file.id}>
                    <Key
                      k={digit(i)}
                      action={() =>
                        go({ title: "File details", file, directory })
                      }
                    >
                      {file.filename}
                    </Key>
                    <span>{file.size}</span>
                    <span>{date(file.date).split(",")[0]}</span>
                    <span>{file.description}</span>
                  </div>
                ))}
                <p>
                  {entries.length} files,{" "}
                  {entries.reduce((n, f) => n + f.size, 0).toLocaleString()}{" "}
                  bytes total · Select a file for details and download.
                </p>
              </>
            ) : (
              <p>No files yet.</p>
            )}
            <nav>
              <Key k="U" action={() => go({ title: "Upload file", directory })}>
                Upload
              </Key>
              <Key k="Q" action={areas}>
                Quit
              </Key>
            </nav>
          </>
        );
      }
    }
  }
  const initial = title === "Welcome" && config;
  return (
    <>
      <header>
        <span>
          <b aria-hidden="true">▂▄▆█</b> {config?.name ?? "BBS"}
        </span>
        <span className="online">
          {config && !config.maintenance ? "● Online" : "○ Offline"}
        </span>
      </header>
      {initial && <Banner name={config.name} />}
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
