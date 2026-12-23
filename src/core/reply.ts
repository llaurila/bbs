import type { Draft, Message } from "./types.js";

export function reply(message: Message): Draft {
  return {
    to: message.from,
    replyTo: message.number,
    subject: /^re:/i.test(message.subject)
      ? message.subject
      : `Re: ${message.subject}`,
    body:
      message.body
        .split(/\r\n?|[\n\u2028\u2029]/)
        .map((line) => `> ${line}`)
        .join("\n") + "\n\n",
  };
}
