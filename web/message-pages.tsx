import type { ReactNode } from "react";
import { reply } from "../src/core/reply.js";
import type { Header, Message } from "../src/core/types.js";
import { Fields, Key } from "./terminal.js";
import {
  digit,
  num,
  path,
  text,
  type BoardPage,
  type MessageScreen,
  type PageContext,
} from "./page-context.js";

export function messagePage(
  ctx: PageContext,
  screen: MessageScreen,
): ReactNode {
  switch (screen.title) {
    case "Message list":
    case "Reader":
    case "Go to message":
    case "New message":
    case "Reply":
      return renderMessagePage(ctx, screen.board);
  }
}

function renderMessagePage(ctx: PageContext, board: BoardPage): ReactNode {
  if (ctx.title === "Go to message") return renderGoTo(ctx, board);
  if (ctx.title === "Reply" || ctx.title === "New message")
    return renderCompose(ctx, board);
  return renderReader(ctx, board);
}

function backToBoard(ctx: PageContext, board: BoardPage) {
  return () =>
    ctx.go({ title: board.message ? "Reader" : "Message list", board });
}

function renderGoTo(ctx: PageContext, board: BoardPage): ReactNode {
  return (
    <Fields
      back={backToBoard(ctx, board)}
      label="Read"
      submit={(data) =>
        ctx.run(() => ctx.open(board, Number(data.get("number"))))
      }
    >
      <label>
        Message number
        <input name="number" type="number" min="1" required />
      </label>
    </Fields>
  );
}

function renderCompose(ctx: PageContext, board: BoardPage): ReactNode {
  const { config, api, go, run, open } = ctx;
  const { area, headers, message } = board;
  const draft = ctx.title === "Reply" ? reply(message!) : undefined;
  return (
    <Fields
      back={backToBoard(ctx, board)}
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

function renderReader(ctx: PageContext, board: BoardPage): ReactNode {
  const { headers, message } = board;
  const position = headers.findIndex(
    (header) => header.number === message?.number,
  );
  return (
    <>
      {renderMessageContent(ctx, board)}
      {renderNavigation(ctx, board, position)}
    </>
  );
}

function renderMessageContent(ctx: PageContext, board: BoardPage): ReactNode {
  const { area, headers, message } = board;
  if (message) {
    return (
      <article>
        <h2>
          Message #{num(message.number)} of{" "}
          {num(headers.at(-1)?.number ?? message.number)}
        </h2>
        <div className="plain">
          {`Area    : ${area.name}\nDate    : ${ctx.date(message.date)}\nFrom    : ${message.from}\nTo      : ${message.to}\nSubject : ${message.subject}`}
          {message.replyTo && `\nReply to: #${message.replyTo}`}
        </div>
        <pre>{message.body}</pre>
      </article>
    );
  }

  return (
    <>
      <h2>{area.name}</h2>
      {!headers.length ? (
        <p>No messages yet.</p>
      ) : (
        board.firstUnread === null && <p>No unread messages.</p>
      )}
      <ul>
        {headers.map((header, index) => (
          <li key={header.number}>
            <Key
              k={digit(index)}
              action={() => ctx.run(() => ctx.open(board, header.number))}
            >
              #{num(header.number)} {header.subject}
            </Key>
            <div>
              {header.from} → {header.to} · {ctx.date(header.date)}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function messageJump(
  ctx: PageContext,
  board: BoardPage,
  current: Message | undefined,
  key: string,
  label: string,
  header?: Header,
): ReactNode {
  return (
    <Key
      k={key}
      disabled={!header || header.number === current?.number}
      action={() => header && ctx.run(() => ctx.open(board, header.number))}
    >
      {label}
    </Key>
  );
}

function renderNavigation(
  ctx: PageContext,
  board: BoardPage,
  position: number,
): ReactNode {
  const { area } = board;
  const { headers, message } = board;
  return (
    <nav>
      {message && (
        <>
          {messageJump(ctx, board, message, "N", "Next", headers[position + 1])}
          {messageJump(ctx, board, message, "P", "Prev", headers[position - 1])}
          <Key k="R" action={() => ctx.go({ title: "Reply", board })}>
            Reply
          </Key>
        </>
      )}
      <Key k="G" action={() => ctx.go({ title: "Go to message", board })}>
        Go to
      </Key>
      {message && (
        <Key k="L" action={() => ctx.run(() => ctx.open(board, "list"))}>
          List
        </Key>
      )}
      <Key k="Q" action={() => ctx.boards(board.scan)}>
        Quit
      </Key>
      {messageJump(ctx, board, message, "F", "First", headers[0])}
      {messageJump(ctx, board, message, "E", "Last", headers.at(-1))}
      <Key k="U" action={() => ctx.run(() => ctx.open(board, "unread"))}>
        First unread
      </Key>
      <Key k="W" action={() => ctx.go({ title: "New message", board })}>
        Write
      </Key>
      <Key
        k="A"
        action={() =>
          ctx.run(async () => {
            await ctx.api(path(area) + "/mark", {});
            await ctx.open(board, "list");
          })
        }
      >
        Mark all read
      </Key>
    </nav>
  );
}
