import type { ReactNode } from "react";
import { reply } from "../src/core/reply.js";
import type { Header, Message } from "../src/core/types.js";
import { Fields, Key } from "./terminal.js";
import {
  digit,
  num,
  path,
  text,
  type MessageScreen,
  type PageContext,
} from "./page-context.js";

export function messagePage(
  ctx: PageContext,
  screen: MessageScreen,
): ReactNode {
  const { config, title, go, api, run, boards, open, date } = ctx;
  switch (screen.title) {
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
  }
}
