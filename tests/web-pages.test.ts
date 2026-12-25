import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Board, Message, PublicConfig, User } from "../src/core/types.js";
import { Banner } from "../web/banner.js";
import { messagePage } from "../web/message-pages.js";
import { systemPage } from "../web/system-pages.js";
import { Fields, Key } from "../web/terminal.js";
import type { PageContext } from "../web/page-context.js";

const config: PublicConfig = {
  name: "Sample BBS",
  description: "A community board",
  sysop: "Operator",
  welcome: "Welcome aboard",
  motd: "Be kind",
  timezone: "UTC",
  registration: true,
  maintenance: false,
  maxMessageLength: 4000,
  maxUploadBytes: 1024,
  theme: null,
  bannerRevision: null,
};
const area = {
  id: "general",
  name: "General",
  description: "Public discussion",
  order: 0,
};
const first: Message = {
  number: 1,
  date: "2026-01-02T03:04:00.000Z",
  from: "NightOwl",
  to: "All",
  subject: "First post",
  body: "Hello <everyone>\nSecond line",
};
const second: Message = {
  number: 2,
  date: "2026-01-03T03:04:00.000Z",
  from: "Sysop",
  to: "All",
  subject: "Second post",
  body: "A follow-up",
};
const user: User = { id: "user-1", nickname: "NightOwl", lastLogin: null };
const board: Board = { ...area, unread: 2, total: 2 };

function context(overrides: Partial<PageContext> = {}): PageContext {
  return {
    config,
    user,
    title: "Message list",
    go: vi.fn(),
    setHome: vi.fn(),
    channel: { current: null },
    api: vi.fn(async () => ({})) as unknown as PageContext["api"],
    run: async (task) => task(),
    connect: vi.fn(async () => {}),
    boards: vi.fn(async () => {}),
    areas: vi.fn(async () => {}),
    files: vi.fn(async () => {}),
    open: vi.fn(async () => {}),
    date: () => "DATE",
    quit: createElement(Key, {
      k: "Q",
      action: vi.fn(),
      children: "Main menu",
    }),
    welcome: vi.fn(),
    about: createElement(Key, {
      k: "A",
      action: vi.fn(),
      children: "About",
    }),
    previous: "First visit",
    ...overrides,
  };
}

type TestElement = React.ReactElement<{
  children?: ReactNode;
  action?: () => void | Promise<void>;
}>;

function elements(node: ReactNode): TestElement[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const element = node as TestElement;
  const own = [element];
  if (typeof element.type === "function") {
    const render = element.type as unknown as (
      props: TestElement["props"],
    ) => ReactNode;
    return [...own, ...elements(render(element.props))];
  }
  return [...own, ...elements(element.props.children)];
}

function findComponent<P>(
  node: ReactNode,
  component: React.ComponentType<P>,
): React.ReactElement<P> {
  const found = elements(node).find((element) => element.type === component);
  if (!found)
    throw new Error(`Missing ${component.displayName ?? component.name}`);
  return found as React.ReactElement<P>;
}

function markup(node: ReactNode) {
  return renderToStaticMarkup(createElement("main", null, node));
}

function formData(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("web banner", () => {
  it("encodes reserved characters defensively in a banner revision URL", () => {
    // Deliberately invalid for the endpoint: this isolates URL construction only.
    const html = renderToStaticMarkup(
      createElement(Banner, { name: "BBS", revision: "bbs/one?x=1" }),
    );
    expect(html).toContain(
      '/api/branding/banner?revision=bbs%2Fone%3Fx%3D1',
    );
  });

  it("uses decorative same-origin artwork and a wrapping name fallback", () => {
    const html = renderToStaticMarkup(
      createElement(Banner, { name: "BBS", revision: "rev-1" }),
    );
    expect(html).toContain(
      '<img src="/api/branding/banner?revision=rev-1" alt="" aria-hidden="true"',
    );
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("BULLETIN BOARD SYSTEM");

    const fallback = renderToStaticMarkup(
      createElement(Banner, { name: "Community Node" }),
    );
    expect(fallback).toContain('<div class="banner-fallback"><h2>Community Node</h2>');
    expect(fallback).not.toContain("<img");
    const longName = "x".repeat(121);
    expect(
      renderToStaticMarkup(createElement(Banner, { name: longName })),
    ).toContain(`<h2>${longName}</h2>`);
  });
});

describe("message page characterization", () => {
  it("renders empty and populated lists, including unread state", () => {
    const empty = markup(
      messagePage(context(), {
        title: "Message list",
        board: { area, scan: false, headers: [], firstUnread: null },
      }),
    );
    expect(empty).toContain("No messages yet.");

    const list = markup(
      messagePage(context(), {
        title: "Message list",
        board: {
          area,
          scan: true,
          headers: [first, second],
          firstUnread: 2,
        },
      }),
    );
    expect(list).toContain("General");
    expect(list).toContain("#0001 First post");
    expect(list).toContain("NightOwl → All · DATE");
    expect(list).not.toContain("No unread messages.");
  });

  it("renders a plain-text reader and routes next-message selection", async () => {
    const open = vi.fn(async () => {});
    const ctx = context({ open, title: "Reader" });
    const node = messagePage(ctx, {
      title: "Reader",
      board: {
        area,
        scan: false,
        headers: [first, second],
        firstUnread: 2,
        message: first,
      },
    });
    const html = markup(node);
    expect(html).toContain("Message #0001 of 0002");
    expect(html).toContain("Hello &lt;everyone&gt;\nSecond line");
    expect(html).toContain('aria-keyshortcuts="N"');
    expect(html).toContain('aria-keyshortcuts="P" type="button" disabled=""');

    const next = elements(node).find(
      (element) => element.type === Key && element.props.children === "Next",
    );
    await next?.props.action?.();
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ area, scan: false }),
      2,
    );
  });

  it("submits Go To, Write and Reply forms through their page callbacks", async () => {
    const open = vi.fn(async () => {});
    const api = vi.fn(async (path: string) => {
      expect(path).toBe("boards/general");
      return { ...second, number: 3 };
    });
    const go = vi.fn();
    const ctx = context({
      api: api as unknown as PageContext["api"],
      go,
      open,
    });
    const pageBoard = {
      area,
      scan: false,
      headers: [first, second],
      firstUnread: null,
    };

    const goto = findComponent(
      messagePage(context({ ...ctx, title: "Go to message" }), {
        title: "Go to message",
        board: pageBoard,
      }),
      Fields,
    );
    await goto.props.submit(formData({ number: "2" }));
    expect(open).toHaveBeenCalledWith(pageBoard, 2);

    api.mockClear();
    const write = findComponent(
      messagePage(context({ ...ctx, title: "New message" }), {
        title: "New message",
        board: pageBoard,
      }),
      Fields,
    );
    await write.props.submit(
      formData({ to: "All", subject: "New", body: "A new public post" }),
    );
    expect(api).toHaveBeenCalledWith("boards/general", {
      to: "All",
      subject: "New",
      body: "A new public post",
      replyTo: undefined,
    });
    expect(go).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Reader",
        board: expect.objectContaining({
          message: expect.objectContaining({ number: 3 }),
        }),
      }),
    );
    expect(open).toHaveBeenLastCalledWith(pageBoard, 3);

    const replyPage = context({ ...ctx, title: "Reply" });
    const reply = findComponent(
      messagePage(replyPage, {
        title: "Reply",
        board: { ...pageBoard, message: first },
      }),
      Fields,
    );
    const replyHtml = markup(
      messagePage(replyPage, {
        title: "Reply",
        board: { ...pageBoard, message: first },
      }),
    );
    expect(replyHtml).toContain("Reply to #1");
    expect(replyHtml).toContain("&gt; Hello &lt;everyone&gt;");
    await reply.props.submit(
      formData({
        to: "All",
        subject: "Re: First post",
        body: "> Hello\nResponse",
      }),
    );
    expect(api).toHaveBeenLastCalledWith("boards/general", {
      to: "All",
      subject: "Re: First post",
      body: "> Hello\nResponse",
      replyTo: 1,
    });
  });
});

describe("system page characterization", () => {
  it("renders welcome, maintenance, about and goodbye states", async () => {
    const ctx = context();
    const welcome = markup(systemPage(ctx, { title: "Welcome" }));
    expect(welcome).toContain("Welcome aboard");
    expect(welcome).toContain('aria-keyshortcuts="R"');
    expect(welcome).toContain("Register");

    const closedRegistration = markup(
      systemPage(context({ config: { ...config, registration: false } }), {
        title: "Welcome",
      }),
    );
    expect(closedRegistration).not.toContain("Register");

    const about = markup(systemPage(ctx, { title: "About" }));
    expect(about).toContain("Sample BBS");
    expect(about).toContain("Registration : Open");
    expect(markup(systemPage(ctx, { title: "Maintenance" }))).toContain(
      "Maintenance in progress.",
    );
    expect(markup(systemPage(ctx, { title: "Goodbye" }))).toContain(
      "Disconnected from Sample BBS. Thanks for calling!",
    );
    const reconnect = elements(systemPage(ctx, { title: "Maintenance" })).find(
      (element) =>
        element.type === Key && element.props.children === "Reconnect",
    );
    await reconnect?.props.action?.();
    expect(ctx.connect).toHaveBeenCalledOnce();
  });

  it("submits registration, sign-in and password-change flows", async () => {
    const api = vi.fn(async (path: string) =>
      path === "login" ? user : undefined,
    );
    const go = vi.fn();
    const setHome = vi.fn();
    const posted = vi.fn();
    const ctx = context({
      api: api as unknown as PageContext["api"],
      go,
      setHome,
      channel: {
        current: { postMessage: posted } as unknown as BroadcastChannel,
      },
    });

    const register = findComponent(
      systemPage(ctx, { title: "Register" }),
      Fields,
    );
    await register.props.submit(
      formData({
        nickname: "NewUser",
        password: "secure-pass",
        realName: "New Person",
      }),
    );
    expect(api).toHaveBeenCalledWith("register", {
      nickname: "NewUser",
      password: "secure-pass",
      realName: "New Person",
    });
    expect(go).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Sign in", nickname: "NewUser" }),
    );

    go.mockClear();
    const signIn = findComponent(
      systemPage(ctx, {
        title: "Sign in",
        nickname: "NewUser",
        notice: "Please sign in",
      }),
      Fields,
    );
    await signIn.props.submit(
      formData({ nickname: "NewUser", password: "secure-pass" }),
    );
    expect(api).toHaveBeenCalledWith("login", {
      nickname: "NewUser",
      password: "secure-pass",
    });
    expect(setHome).toHaveBeenCalledWith({ config, user });
    expect(posted).toHaveBeenCalledWith("changed");
    expect(api).toHaveBeenLastCalledWith("boards", undefined, user.id);

    api.mockClear();
    const change = findComponent(
      systemPage(ctx, { title: "Change password" }),
      Fields,
    );
    await change.props.submit(
      formData({ current: "old-pass", password: "new-pass" }),
    );
    expect(api).toHaveBeenCalledWith("password", {
      current: "old-pass",
      password: "new-pass",
    });
    expect(setHome).toHaveBeenLastCalledWith({ config, user: null });
    expect(go).toHaveBeenLastCalledWith({
      title: "Sign in",
      notice: "Password changed. Sign in again.",
    });
  });

  it("shows a selected MOTD as plain text and omits it when absent", () => {
    const screen = { title: "Main menu" as const };
    const present = markup(
      systemPage(
        context({ config: { ...config, motd: "<script>alert(1)</script>" } }),
        screen,
      ),
    );
    expect(present).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(present).not.toContain("<script>");
    const absent = markup(
      systemPage(context({ config: { ...config, motd: "" } }), screen),
    );
    expect(absent).not.toContain('<p class="plain">');
  });

  it("shows main-menu counts and invokes message-board, file-area and logout callbacks", async () => {
    const boards = vi.fn(async () => {});
    const areas = vi.fn(async () => {});
    const api = vi.fn(async () => undefined);
    const setHome = vi.fn();
    const go = vi.fn();
    const ctx = context({
      boards,
      areas,
      api: api as unknown as PageContext["api"],
      setHome,
      go,
    });
    const screen = {
      title: "Main menu" as const,
      boards: [{ ...board, unread: 4 }],
    };
    const node = systemPage(ctx, screen);
    const html = markup(node);
    expect(html).toContain("Welcome, NightOwl!");
    expect(html).toContain("New messages : 4");
    expect(html).toContain("Be kind");

    const action = async (label: string) => {
      const button = elements(node).find(
        (element) => element.type === Key && element.props.children === label,
      );
      await button?.props.action?.();
    };
    await action("Message boards");
    await action("File areas");
    await action("Scan for new messages");
    expect(boards).toHaveBeenNthCalledWith(1);
    expect(areas).toHaveBeenCalledOnce();
    expect(boards).toHaveBeenNthCalledWith(2, true);

    await action("Goodbye");
    expect(api).toHaveBeenCalledWith("logout", {});
    expect(setHome).toHaveBeenCalledWith({ config, user: null });
    expect(go).toHaveBeenCalledWith({ title: "Goodbye" });
  });
});
